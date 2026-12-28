# -*- coding: utf-8 -*-
"""WorkBuddy 无打包模拟部署验收，仅使用临时目录与合成数据。"""
from __future__ import annotations

import base64
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing, contextmanager
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.authentication import AuthCredentials, AuthenticationBackend, SimpleUser
from starlette.middleware.authentication import AuthenticationMiddleware

from backend.app.main import create_app  # noqa: F401  (确保共享模块路径可用)
import health_repository as hs
from deploy.assets import allowed_asset
from deploy.build_workbuddy import RUNTIME_FILES
from deploy.workbuddy import WORKSPACE_PERMISSION, create_workbuddy_app

CLEAN_KEYS = (
    "HEALTH_CONFIG", "HEALTH_DB_PATH", "HEALTH_AI_URL", "HEALTH_AI_MODEL", "HEALTH_AI_KEY",
)


def _write_config(config: Path, data: Path, adapter: str = "workbuddy", *, create_root: bool = True) -> None:
    if create_root:
        data.mkdir(parents=True, exist_ok=True)
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(
        f'[runtime]\nadapter = "{adapter}"\n'
        '[workspace]\nid = "synthetic"\nname = "合成档案"\n'
        f'root = {json.dumps(data.as_posix(), ensure_ascii=False)}\n'
        '[database]\nprovider = "sqlite"\npath = "health.db"\n'
        '[storage]\nprovider = "filesystem"\noriginals = "originals"\n'
        'documents = "documents"\nbackups = "backups"\n'
        'exports = "exports"\nimports = "imports"\n',
        encoding="utf-8",
    )


class _TestAuth(AuthenticationBackend):
    """仅由测试端改变认证结果，HTTP 请求不能修改这一状态。"""

    principal = None

    async def authenticate(self, _connection):
        return self.principal


def _authorized(auth: _TestAuth) -> None:
    auth.principal = (
        AuthCredentials(["authenticated", WORKSPACE_PERMISSION]),
        SimpleUser("synthetic"),
    )


class WorkbuddyDeploymentTests(unittest.TestCase):
    @contextmanager
    def _environment(self, **values):
        with patch.dict(os.environ, {}, clear=False):
            for key in CLEAN_KEYS:
                os.environ.pop(key, None)
            os.environ.update(values)
            yield

    def _make_workspace(self, *, initialized: bool = True, mounted: bool = True):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        base = Path(directory.name)
        data, config = base / "data", base / "workspace.toml"
        if mounted:
            data.mkdir()
        if initialized:
            with closing(sqlite3.connect(data / "health.db")):
                pass
        _write_config(config, data, create_root=mounted)
        static = base / "public"
        static.mkdir()
        (static / "index.html").write_text("合成界面", encoding="utf-8")
        return base, static, config, data

    def test_asset_whitelist_lazy_chunks_worker_and_mime(self):
        with tempfile.TemporaryDirectory() as tmp, self._environment():
            static = Path(tmp) / "public"
            files = {
                "index.html": "<!doctype html><title>合成界面</title>",
                "assets/AboutView-Ab12Cd34.js": "export const synthetic = 1;",
                "assets/AboutView-Ab12Cd34.css": "body{color:black}",
                "assets/pdf.worker.min-Ab12Cd34.mjs": "export default {};",
                "assets/pdf.worker-Cd34Ef56.mjs": "export default {};",
                "assets/vendor/echarts.min.js": "export default {};",
                "health.db": "synthetic-private",
                ".env": "SYNTHETIC_SECRET=hidden",
                "workspace.toml": 'root = "synthetic"',
                "assets/secret-Ab12Cd34.json": "{}",
                "assets/other-Ab12Cd34.mjs": "export default {};",
            }
            for name, text in files.items():
                target = static / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")

            for good in (
                "index.html",
                "assets/AboutView-Ab12Cd34.js",
                "assets/AboutView-Ab12Cd34.css",
                "assets/pdf.worker.min-Ab12Cd34.mjs",
                "assets/pdf.worker-Ab12Cd34.mjs",
                "assets/vendor/echarts.min.js",
            ):
                with self.subTest(allowed=good):
                    self.assertTrue(allowed_asset(good))
            for bad in (
                "health.db",
                "../health.db",
                "/assets/AboutView-Ab12Cd34.js",
                "assets/../health.db",
                "assets/..%2fhealth.db",
                "assets\\..\\health.db",
                "assets/AboutView-Ab12Cd34.js?url",
                "assets/AboutView-Ab12Cd34.js.map",
                "assets/secret-Ab12Cd34.json",
                "assets/other-Ab12Cd34.mjs",
                "assets/pdf.worker.min-Ab12Cd34.mjs?url",
                "assets/pdf.worker.min-Ab12Cd34.js",
                "assets/pdf.worker.min-1234567.mjs",
                "assets/pdf.worker.min-123456789.mjs",
                "assets/pdf.worker.evil-Ab12Cd34.mjs",
            ):
                with self.subTest(denied=bad):
                    self.assertFalse(allowed_asset(bad))

            with TestClient(create_workbuddy_app(static)) as client:
                index = client.get("/")
                self.assertEqual(index.status_code, 200)
                self.assertIn("合成界面", index.text)
                for path in (
                    "/assets/AboutView-Ab12Cd34.js",
                    "/assets/pdf.worker.min-Ab12Cd34.mjs",
                    "/assets/pdf.worker-Cd34Ef56.mjs",
                ):
                    with self.subTest(asset=path):
                        response = client.get(path)
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.headers.get("x-content-type-options"), "nosniff")
                        media_type = response.headers["content-type"].split(";")[0]
                        self.assertIn(media_type, ("text/javascript", "application/javascript"))
                for path in (
                    "/health.db", "/.env", "/workspace.toml",
                    "/assets/../health.db", "/assets/%2e%2e/health.db",
                    "/assets/secret-Ab12Cd34.json", "/assets/other-Ab12Cd34.mjs",
                ):
                    with self.subTest(denied_path=path):
                        self.assertEqual(client.get(path).status_code, 404)

    def test_runtime_whitelist_includes_recovery_router(self):
        self.assertIn("backend/app/routers/recovery.py", RUNTIME_FILES)

    def test_unauthenticated_missing_permission_and_local_config_lockdown(self):
        _, static, config, data = self._make_workspace()
        auth = _TestAuth()
        app = AuthenticationMiddleware(create_workbuddy_app(static), backend=auth)
        with self._environment(HEALTH_CONFIG=str(config)), TestClient(app) as client:
            with self.subTest("匿名"):
                self.assertEqual(client.get("/").status_code, 200)
                forged = {"X-Forwarded-User": "synthetic", "Authorization": "Bearer fake"}
                for path in (
                    "/api/all", "/api/visits", "/api/profiles", "/api/health",
                    "/api/export/standard", "/files/sample.png",
                ):
                    with self.subTest(route=path):
                        self.assertEqual(client.get(path, headers=forged).status_code, 401)
                self.assertEqual(client.post("/api/profiles", json={"name": "合成成员"}).status_code, 401)
                self.assertEqual(client.post("/api/import", json={"profile": "default"}).status_code, 401)
                runtime = client.get("/api/runtime")
                self.assertEqual(runtime.headers.get("cache-control"), "no-store")
                self.assertEqual(runtime.json()["workspace"], {"connected": False, "id": "", "name": ""})
                self.assertFalse(any(runtime.json()["capabilities"].values()))

            auth.principal = (AuthCredentials(["authenticated"]), SimpleUser("synthetic"))
            with self.subTest("缺权限"):
                self.assertEqual(client.get("/api/all").status_code, 403)
                self.assertEqual(client.get("/api/export/standard").status_code, 403)
                self.assertFalse(client.get("/api/runtime").json()["workspace"]["connected"])

            _authorized(auth)
            with self.subTest("已授权"):
                self.assertEqual(client.get("/api/all").status_code, 200)
                payload = client.get("/api/runtime").json()
                self.assertTrue(payload["workspace"]["connected"])
                self.assertRegex(payload["workspace"]["id"], r"^[a-f0-9]{64}$")
                self.assertEqual(payload["workspace"]["name"], "合成档案")
                capabilities = payload["capabilities"]
                self.assertTrue(capabilities["backup"])
                self.assertFalse(capabilities["localFileAccess"])
                self.assertFalse(capabilities["modelSettings"])
                self.assertFalse(capabilities["workspaceSwitch"])
                blocked = client.post(
                    "/api/profiles", headers={"Origin": "https://example.invalid"},
                    json={"name": "合成成员"},
                )
                self.assertEqual(blocked.status_code, 403)
                created = client.post(
                    "/api/profiles", headers={"Origin": "http://testserver"},
                    json={"name": "合成成员"},
                )
                self.assertEqual(created.status_code, 200)

            with self.subTest("禁止本地配置修改"):
                for method, path, body in (
                    ("GET", "/api/ai/config", None),
                    ("POST", "/api/ai/config", {"mode": "magpie"}),
                    ("GET", "/api/mcp/config", None),
                    ("POST", "/api/agent", {"action": "list_profiles"}),
                ):
                    kwargs = {"json": body} if body is not None else {}
                    response = client.request(method, path, **kwargs)
                    self.assertEqual(response.status_code, 403, path)
                self.assertFalse((data / "health.agent-token").exists())
                self.assertFalse((data / "health.ai-settings.json").exists())

    def test_no_config_missing_mount_and_uninitialized_workspace(self):
        with tempfile.TemporaryDirectory() as tmp, self._environment():
            base = Path(tmp)
            static = base / "public"
            static.mkdir()
            (static / "index.html").write_text("合成界面", encoding="utf-8")

            fallback = base / "fallback" / "health.db"
            os.environ["HEALTH_DB_PATH"] = str(fallback)
            with TestClient(create_workbuddy_app(static)) as client:
                runtime = client.get("/api/runtime").json()
                self.assertEqual(runtime["workspace"], {"connected": False, "id": "", "name": ""})
                self.assertFalse(any(runtime["capabilities"].values()))
                for path in ("/api/all", "/api/visits", "/files/sample.png"):
                    with self.subTest(route=path):
                        self.assertEqual(client.get(path).status_code, 503)
            self.assertFalse(fallback.parent.exists())
            os.environ.pop("HEALTH_DB_PATH", None)

            missing = base / "missing-mount"
            missing_config = base / "missing.toml"
            _write_config(missing_config, missing, create_root=False)
            os.environ["HEALTH_CONFIG"] = str(missing_config)
            with TestClient(create_workbuddy_app(static)) as client:
                self.assertFalse(client.get("/api/runtime").json()["workspace"]["connected"])
                self.assertEqual(client.get("/api/all").status_code, 503)
            self.assertFalse(missing.exists())

            empty = base / "empty-mount"
            empty_config = base / "empty.toml"
            _write_config(empty_config, empty)
            os.environ["HEALTH_CONFIG"] = str(empty_config)
            with TestClient(create_workbuddy_app(static)) as client:
                self.assertFalse(client.get("/api/runtime").json()["workspace"]["connected"])
                self.assertEqual(client.get("/api/visits").status_code, 503)
            self.assertFalse((empty / "health.db").exists())
            self.assertEqual(list(empty.iterdir()), [])

    def test_workspace_removed_after_startup_returns_503(self):
        _, static, config, data = self._make_workspace()
        auth = _TestAuth()
        _authorized(auth)
        app = AuthenticationMiddleware(create_workbuddy_app(static), backend=auth)
        with self._environment(HEALTH_CONFIG=str(config)), TestClient(app) as client:
            self.assertEqual(client.get("/api/all").status_code, 200)
            (data / "health.db").unlink()
            self.assertEqual(client.get("/api/all").status_code, 503)

    def test_resource_limits(self):
        _, static, config, data = self._make_workspace()
        docs = data / "documents"
        docs.mkdir(parents=True, exist_ok=True)
        (docs / "small.md").write_text("合成文档", encoding="utf-8")
        (docs / "oversized.md").write_bytes(b"x" * 200_001)
        auth = _TestAuth()
        _authorized(auth)
        app = AuthenticationMiddleware(create_workbuddy_app(static), backend=auth)
        with self._environment(
            HEALTH_CONFIG=str(config),
            HEALTH_AI_URL="https://model.example.invalid/v1/chat/completions",
            HEALTH_AI_MODEL="synthetic-vision",
        ), TestClient(app) as client:
            self.assertEqual(client.get("/api/documents/small.md").json(), {"text": "合成文档"})
            for path in ("/api/documents/oversized.md", "/api/documents/../health.db"):
                with self.subTest(document=path):
                    self.assertEqual(client.get(path).status_code, 404)

            with patch.object(hs, "MAX_IMAGE", 16):
                image = base64.b64encode(b"x" * 17).decode()
                version = client.get("/api/all").json()["snapshotVersion"]
                rows = [{
                    "id": "r1", "date": "2000-01-01", "title": "合成报告",
                    "file": f"data:image/png;base64,{image}",
                }]
                rejected = client.put("/api/reports", headers={"X-Health-Version": version}, json=rows)
                self.assertEqual(rejected.status_code, 400, rejected.text)
                snapshot = client.get("/api/all").json()
                self.assertEqual(snapshot["reports"], [])
                self.assertEqual(snapshot["snapshotVersion"], version)
                self.assertEqual(list((data / "originals" / "files").iterdir()), [])
                parsed = client.post("/api/ai/parse", content=b"x" * 17)
                self.assertEqual(parsed.status_code, 413, parsed.text)


if __name__ == "__main__":
    unittest.main()

"""健康档案的启动和部署授权测试，仅使用临时合成数据。"""
import base64
import io
import json
import os
import sqlite3
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.authentication import AuthCredentials, AuthenticationBackend, SimpleUser
from starlette.middleware.authentication import AuthenticationMiddleware

from backend.app.main import create_app
from deploy.workbuddy import WORKSPACE_PERMISSION, create_workbuddy_app
from Tools.schema_upgrade import LEGACY_VERSION, ensure_legacy


def _write_config(config: Path, data: Path, adapter: str = "local"):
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


class RuntimeTests(unittest.TestCase):
    def test_missing_config_leaves_api_disconnected(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "should-not-exist" / "health.db"
            with patch.dict(os.environ):
                os.environ.pop("HEALTH_CONFIG", None)
                os.environ.pop("HEALTH_DB_PATH", None)
                self._check_unconfigured(create_app())
                os.environ["HEALTH_DB_PATH"] = str(data)
                self._check_unconfigured(create_workbuddy_app())
            self.assertFalse(data.parent.exists())

    def test_invalid_config_never_falls_back_or_initializes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            configuration = root / "workspace.toml"
            data = root / "data"
            data.mkdir()
            with patch.dict(os.environ, {
                "HEALTH_CONFIG": str(configuration), "HEALTH_DB_PATH": str(root / "fallback.db"),
            }):
                self._check_unconfigured(create_app())
                _write_config(configuration, data)
                self._check_unconfigured(create_app())
                _write_config(configuration, data, adapter="workbuddy")
                self._check_unconfigured(create_workbuddy_app())
            self.assertEqual(list(data.iterdir()), [])
            self.assertFalse((root / "fallback.db").exists())

    def test_legacy_database_is_disconnected_at_startup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            config = root / "workspace.toml"
            _write_config(config, data)
            database = data / "health.db"
            with closing(sqlite3.connect(database)) as connection, connection:
                connection.execute("BEGIN")
                ensure_legacy(connection)
            with patch.dict(os.environ, {"HEALTH_CONFIG": str(config), "HEALTH_DB_PATH": ""}):
                with TestClient(create_app()) as client:
                    runtime = client.get("/api/runtime").json()
                    self.assertEqual(runtime["workspace"], {"connected": False, "id": "", "name": ""})
                    self.assertFalse(any(runtime["capabilities"].values()))
                    for route in ("/api/all", "/api/observations", "/api/visits"):
                        with self.subTest(route=route):
                            self.assertEqual(client.get(route).status_code, 503)
            with closing(sqlite3.connect(database)) as connection:
                self.assertEqual(connection.execute("SELECT v FROM schema_version").fetchone()[0], LEGACY_VERSION)

    def _check_unconfigured(self, app):
        with TestClient(app) as client:
            runtime = client.get("/api/runtime")
            expected = {"connected": False, "id": "", "name": ""}
            self.assertEqual(runtime.json()["workspace"], expected)
            self.assertFalse(any(runtime.json()["capabilities"].values()))
            for route in ("/api/all", "/api/visits", "/api/profiles", "/api/health", "/files/sample.png"):
                with self.subTest(route=route):
                    self.assertEqual(client.get(route).status_code, 503)
            self.assertEqual(client.get("/api/runtime").headers["Cache-Control"], "no-store")

    def test_same_workspace_name_and_id_have_distinct_cache_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ids = []
            for folder in ("first", "second"):
                data = root / folder
                data.mkdir()
                config = root / f"{folder}.toml"
                _write_config(config, data)
                with closing(sqlite3.connect(data / "health.db")):
                    pass
                with patch.dict(os.environ, {"HEALTH_CONFIG": str(config)}), TestClient(create_app()) as client:
                    workspace = client.get("/api/runtime").json()["workspace"]
                    self.assertTrue(workspace["connected"])
                    self.assertEqual(workspace["name"], "合成档案")
                    self.assertRegex(workspace["id"], r"^[a-f0-9]{64}$")
                    self.assertEqual(client.get("/api/runtime").json()["workspace"]["id"], workspace["id"])
                    ids.append(workspace["id"])
            self.assertNotEqual(*ids)

    def test_trusted_identity_and_member_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data, static = root / "data", root / "static"
            data.mkdir()
            static.mkdir()
            (static / "index.html").write_text("Synthetic app", encoding="utf-8")
            (static / "health.db").write_text("not public", encoding="utf-8")
            config = root / "workspace.toml"
            _write_config(config, data, adapter="workbuddy")
            with closing(sqlite3.connect(data / "health.db")):
                pass

            auth = _TestAuth()
            app = AuthenticationMiddleware(create_workbuddy_app(static), backend=auth)
            with patch.dict(os.environ, {"HEALTH_CONFIG": str(config), "HEALTH_DB_PATH": ""}):
                with TestClient(app) as client:
                    self._check_authorization(client, auth, data)
                    self._check_member_actions(client, data)

    def _check_authorization(self, client, auth, data):
        self.assertEqual(client.get("/").text, "Synthetic app")
        for path in ("/health.db", "/assets/health.db", "/backend/app/main.py", "/.env"):
            self.assertEqual(client.get(path).status_code, 404)
        forged = {"X-Health-Profile": "default", "X-Forwarded-User": "synthetic", "Authorization": "Bearer fake"}
        for path in ("/api/profiles", "/api/health", "/api/all", "/files/sample.png", "/api/export/standard"):
            self.assertEqual(client.get(path, headers=forged).status_code, 401)
        self.assertEqual(client.post("/api/import", json={"profile": "default"}).status_code, 401)
        self.assertFalse(client.get("/api/runtime").json()["workspace"]["connected"])
        auth.principal = (AuthCredentials(["authenticated"]), SimpleUser("synthetic"))
        self.assertEqual(client.get("/api/all").status_code, 403)
        auth.principal = (AuthCredentials(["authenticated", WORKSPACE_PERMISSION]), SimpleUser("synthetic"))
        runtime = client.get("/api/runtime")
        workspace = runtime.json()["workspace"]
        self.assertTrue(workspace["connected"])
        self.assertRegex(workspace["id"], r"^[a-f0-9]{64}$")
        self.assertEqual(workspace["name"], "合成档案")
        self.assertFalse(runtime.json()["capabilities"]["localFileAccess"])
        self.assertFalse(runtime.json()["capabilities"]["modelSettings"])
        self.assertEqual(client.get("/api/ai/config").status_code, 403)
        self.assertEqual(client.post("/api/ai/config", json={"mode": "magpie"}).status_code, 403)
        self.assertNotIn(str(data), client.get("/api/health").text)
        self.assertEqual(client.get("/api/mcp/config").status_code, 403)
        self.assertEqual(client.post("/api/agent", json={"action": "list_profiles"}).status_code, 403)
        denied = client.post("/api/profiles", headers={"Origin": "https://example.invalid"}, json={"name": "Blocked"})
        self.assertEqual(denied.status_code, 403)
        self.assertFalse((data / "health.agent-token").exists())

    def _check_member_actions(self, client, data):
        member = client.post("/api/profiles", json={"name": "Synthetic member"}, headers={"Origin": "http://testserver"})
        self.assertEqual(member.status_code, 200)
        pid = member.json()["id"]
        headers = {"X-Health-Profile": pid}
        reports = [
            {"id": label, "date": "2000-01-01", "title": "Synthetic report"}
            for label in ("one", "two")
        ]
        for version_header in (None, "", "   "):
            with self.subTest(version_header=version_header):
                request_headers = dict(headers)
                if version_header is not None:
                    request_headers["X-Health-Version"] = version_header
                rejected = client.put("/api/reports", headers=request_headers, json=reports)
                self.assertEqual(rejected.status_code, 428, rejected.text)
        version = client.get("/api/all", headers=headers).json()["snapshotVersion"]
        saved = client.put(
            "/api/reports", headers={**headers, "X-Health-Version": version}, json=reports
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        payload = {"date": "2000-01-01", "chief": "synthetic visit", "reportIds": ["one", "two"]}
        response = client.post("/api/visits", json=payload, headers=headers)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(client.get("/api/visits").json(), [])
        self.assertEqual(client.get("/api/visits", headers=headers).json()[0]["reportIds"], ["one", "two"])
        self.assertEqual(client.get("/api/visits?profile=ghost").status_code, 404)

        image = base64.b64encode(b"synthetic attachment").decode()
        version = client.get("/api/all", headers=headers).json()["snapshotVersion"]
        response = client.put("/api/reports", headers={
            **headers, "X-Health-Version": version,
        }, json=[*reports, {
            "id": "sample", "date": "2000-01-01", "title": "Synthetic report", "file": f"data:image/png;base64,{image}",
        }])
        self.assertEqual(response.status_code, 200, response.text)
        image_url = response.json()["files"][2]
        self.assertEqual(client.get(image_url.split("?")[0]).status_code, 404)
        self.assertEqual(client.get(image_url).content, b"synthetic attachment")
        original = data / "originals" / "synthetic.pdf"
        original.write_bytes(b"synthetic original")
        self.assertEqual(client.get("/api/originals/synthetic.pdf").content, b"synthetic original")
        self.assertEqual(client.get(f"/api/originals/synthetic.pdf?profile={pid}").status_code, 404)

        archive = client.get("/api/export/standard")
        self.assertEqual(archive.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(archive.content)) as package:
            contents = package.read("archives/default.db")
            self.assertNotIn(b"Synthetic member", contents)
        upload = {"fileBase64": base64.b64encode(archive.content).decode()}
        preview = client.post("/api/import/standard/preview", json=upload)
        self.assertEqual(preview.status_code, 200)
        self.assertEqual([a["counts"]["visits"] for a in preview.json()["archives"]], [0, 1])
        self.assertEqual(list((data / "imports").iterdir()), [])
        self.assertEqual(client.get("/api/visits").json(), [])

        upload["mappings"] = [{"sourceCode": pid, "targetCode": "../unsafe", "targetName": "Denied"}]
        self.assertEqual(client.post("/api/import/standard", json=upload).status_code, 400)
        upload["mappings"] = [{"sourceCode": pid, "targetCode": "imported", "targetName": "Imported member"}]
        self.assertEqual(client.post("/api/import/standard", json=upload).status_code, 200)
        self.assertEqual(client.get("/api/visits?profile=imported").json()[0]["reportIds"], ["one", "two"])
        self.assertEqual(client.get("/api/visits").json(), [])


if __name__ == "__main__":
    unittest.main()

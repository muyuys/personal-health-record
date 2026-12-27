"""Independent workspace regressions using only generated archives and loopback HTTP."""

from contextlib import contextmanager
from dataclasses import FrozenInstanceError
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, build_opener, ProxyHandler

import health_services as features
import health_repository as server
from health_workspace import WorkspaceError, load_workspace, public_runtime


HERE = Path(__file__).resolve().parent
OPENER = build_opener(ProxyHandler({}))


class WorkspaceFixture:
    def setUp(self):
        super().setUp()
        scratch = tempfile.TemporaryDirectory(prefix="health-workspace-tests-")
        self.addCleanup(scratch.cleanup)
        self.base = Path(scratch.name).resolve()
        self.config = self.base / "settings" / "archive.toml"
        self.config.parent.mkdir()
        self.data = self.base / "external archive"

    def write_config(self, *, root="../external archive", database="sqlite", db_path="db/health test.db",
                     storage="filesystem", documents="notes", originals="originals"):
        self.config.write_text(f'''[runtime]
adapter = "local"
[workspace]
id = "family"
name = "Synthetic archive"
root = {json.dumps(root)}
[database]
provider = {json.dumps(database)}
path = {json.dumps(db_path)}
[storage]
provider = {json.dumps(storage)}
documents = {json.dumps(documents)}
originals = {json.dumps(originals)}
backups = "copies"
imports = "inbound"
exports = "outbound"
''', encoding="utf-8")

    def load_config(self):
        with patch.dict(os.environ, {"HEALTH_CONFIG": str(self.config)}, clear=True):
            return load_workspace()

    def directory_link(self, path, target):
        if os.name == "nt":
            result = subprocess.run(["powershell", "-NoProfile", "-Command",
                                     "New-Item -ItemType Junction -Path $env:HEALTH_TEST_LINK -Target $env:HEALTH_TEST_TARGET | Out-Null"],
                                    env={**os.environ, "HEALTH_TEST_LINK": str(path), "HEALTH_TEST_TARGET": str(target)},
                                    capture_output=True, timeout=10)
            if result.returncode:
                self.skipTest("Directory junctions unavailable")
        else:
            try:
                path.symlink_to(target, target_is_directory=True)
            except OSError:
                self.skipTest("Directory links unavailable")


class WorkspaceTests(WorkspaceFixture, unittest.TestCase):
    def test_resolution_precedence_and_no_writes(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(load_workspace())
            self.assertFalse(public_runtime()["workspace"]["connected"])
        self.write_config()
        fallback = self.base / "env.db"
        cli = self.base / "cli.db"
        with patch.dict(os.environ, {"HEALTH_CONFIG": str(self.config), "HEALTH_DB_PATH": str(fallback)}, clear=True):
            ws = load_workspace(cli)
            self.assertEqual(ws.root, self.data)
            self.assertEqual(ws.db_path, self.data / "db" / "health test.db")
            for field, name in {"documents": "notes", "originals": "originals", "backups": "copies",
                                "imports": "inbound", "exports": "outbound"}.items():
                self.assertEqual(getattr(ws, field), self.data / name)
            with self.assertRaises(FrozenInstanceError):
                ws.name = "changed"
            self.assertFalse(ws.allow_create)
            self.assertFalse(public_runtime(ws)["workspace"]["connected"])
        with patch.dict(os.environ, {"HEALTH_DB_PATH": str(fallback)}, clear=True):
            self.assertEqual(load_workspace().db_path, fallback)
            self.assertEqual(load_workspace(cli).db_path, cli)
            self.assertTrue(load_workspace().allow_create)
        self.assertFalse(self.data.exists())
        self.assertFalse(fallback.exists())
        self.assertFalse(cli.exists())

    def test_invalid_configuration_does_not_fall_back(self):
        variants = ({"database": "remote"}, {"storage": "object"}, {"db_path": "../escaped.db"},
                    {"originals": "copies"}, {"documents": "db"}, {"originals": "db/health test_members"},
                    {"root": str(HERE.parent)})
        with patch.dict(os.environ, {"HEALTH_CONFIG": str(self.config), "HEALTH_DB_PATH": str(self.base / "env.db")}, clear=True):
            for kwargs in variants:
                with self.subTest(kwargs=kwargs):
                    self.write_config(**kwargs)
                    with self.assertRaises(WorkspaceError):
                        load_workspace(self.base / "cli.db")
            self.config.write_text("[broken", encoding="utf-8")
            with self.assertRaises(WorkspaceError):
                load_workspace()
        self.assertFalse(self.data.exists())

    def test_public_cache_id_changes_when_the_source_changes(self):
        ids = []
        for name in ("first.db", "second.db"):
            self.write_config(db_path=name)
            ws = self.load_config()
            server.init_db(database=ws.db_path)
            status = public_runtime(ws)
            self.assertTrue(status["workspace"]["connected"])
            self.assertEqual(status["workspace"]["name"], "Synthetic archive")
            self.assertNotIn(str(self.data), json.dumps(status))
            ids.append(status["workspace"]["id"])
        self.assertNotEqual(*ids)

    def test_configured_paths_cannot_follow_links_outside_the_archive(self):
        self.write_config()
        self.data.mkdir()
        outside = self.base / "outside"
        outside.mkdir()
        self.directory_link(self.data / "notes", outside)
        with self.assertRaises(WorkspaceError):
            self.load_config()

    def test_temporary_database_read_does_not_rebind_the_workspace(self):
        self.write_config()
        ws = self.load_config()
        server.init_db(database=ws.db_path)
        imported = self.base / "temporary import.db"
        server.init_db(database=imported)
        with patch.multiple(server, _workspace=ws):
            server.replace_state([{"id": "active", "date": "2026-01-01", "kg": 72}], {})
            self.assertEqual(server.get_all(database=imported)["weights"], [])
            self.assertEqual(server.db_path(), ws.db_path)
            self.assertEqual(server.get_all()["weights"][0]["id"], "active")


class WorkspaceHTTPTests(WorkspaceFixture, unittest.TestCase):
    project = HERE.parent

    def environment(self, **variables):
        env = dict(os.environ)
        env.pop("HEALTH_DB_PATH", None)
        return {**env, **variables}

    @contextmanager
    def running(self, **variables):
        sys.path.insert(0, str(self.project))
        try:
            from backend.test_service import running_service
        finally:
            sys.path.pop(0)
        with patch.dict(os.environ, self.environment(**variables), clear=True), running_service() as url:
            yield url

    def request(self, base, path, *, body=None, method="GET", profile=None, status=200, headers=None):
        headers = dict(headers or {})
        if profile is not None:
            headers["X-Health-Profile"] = profile
        if body is not None:
            headers["Content-Type"] = "application/json"
        if method == "PUT" or path == "/api/import":
            headers["X-Health-Version"] = self.request(base, "/api/all", profile=profile)["snapshotVersion"]
        request = Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                          headers=headers, method=method)
        try:
            response = OPENER.open(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            data = response.read()
            self.assertEqual(response.status, status, (path, data))
            if response.headers.get_content_type() == "application/json":
                return json.loads(data)
            return data

    def test_scoped_documents_originals_attachments_and_backups(self):
        self.write_config()
        ws = self.load_config()
        server.init_db(database=ws.db_path)
        ws.documents.mkdir()
        (ws.documents / "visit.md").write_text("合成提示 默认病历", encoding="utf-8")
        (ws.documents / "_meta").mkdir()
        (ws.documents / "_meta" / "hidden.md").write_text("合成提示 私有映射", encoding="utf-8")
        ws.originals.mkdir()
        (ws.originals / "original.pdf").write_bytes(b"synthetic PDF")
        with self.running(HEALTH_CONFIG=str(self.config)) as url:
            pid = self.request(url, "/api/profiles", method="POST", body={"name": "Synthetic member"})["id"]
            subdb = ws.member_db_path(pid)
            self.assertTrue(subdb.is_file())
            notes = subdb.parent / "private_data"
            notes.mkdir()
            (notes / "visit.md").write_text("合成提示 成员病历", encoding="utf-8")
            for profile, encoded in (("default", "QQ=="), (pid, "Qg==")):
                self.request(url, "/api/reports", method="PUT", profile=profile,
                             body=[{"id": "same", "date": "2026-01-01", "title": "Synthetic report",
                                    "file": "data:image/png;base64," + encoded}])
            self.assertEqual(self.request(url, "/files/same.png"), b"A")
            self.assertEqual(self.request(url, "/files/same.png?profile=" + pid), b"B")
            self.request(url, "/api/diet-days", method="PUT", profile=pid,
                         body=[{"id": "d", "date": "2026-01-01", "photo": {"lunch": "data:image/png;base64,Qw=="}}])
            photo = json.loads(self.request(url, "/api/all", profile=pid)["dietDays"][0]["photo"])["lunch"]
            self.assertEqual(self.request(url, photo), b"C")
            self.request(url, photo.split("?")[0], status=404)
            self.assertEqual(self.request(url, "/api/documents/visit.md")["text"], "合成提示 默认病历")
            self.assertEqual(self.request(url, "/api/documents/visit.md", profile=pid)["text"], "合成提示 成员病历")
            self.request(url, "/api/documents/_meta/hidden.md", status=404)
            self.request(url, "/api/documents/%2e%2e/originals/original.pdf", status=404)
            self.assertEqual(self.request(url, "/api/originals/original.pdf"), b"synthetic PDF")
            self.request(url, "/api/originals/original.pdf", profile=pid, status=404)
            self.request(url, "/files/unrelated%2fsame.png", status=404)
            self.request(url, "/api/all", profile="../default", status=404)
            self.request(url, "/api/all", headers={"Origin": "https://example.test"}, status=403)
            self.request(url, "/api/agent", body={"action": "list_profiles"}, method="POST", status=401)
            for path in ("/api/runtime", "/api/mcp/config"):
                self.assertNotIn(str(self.base), json.dumps(self.request(url, path)))
            exported = self.request(url, "/api/export", profile=pid)
            self.assertEqual(exported["reports"][0]["file"], "data:image/png;base64,Qg==")
            self.assertEqual(json.loads(exported["dietDays"][0]["photo"])["lunch"], "data:image/png;base64,Qw==")
            exported["weights"] = [{"id": "restored", "date": "2026-01-01", "kg": 73}]
            self.request(url, "/api/import", profile=pid, method="POST", body=exported)
            self.assertEqual(self.request(url, "/api/all", profile=pid)["weights"][0]["id"], "restored")
            self.assertEqual(self.request(url, "/api/all")["weights"], [])
            token = ws.agent_token_path().read_text(encoding="utf-8")
            calls = [{"jsonrpc": "2.0", "id": 1, "method": "initialize"},
                     {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "list_profiles"}}]
            bridge = subprocess.run([sys.executable, "-B", "server/health_mcp.py", "--url", url],
                                    cwd=self.project, env=self.environment(HEALTH_CONFIG=str(self.config)),
                                    input="\n".join(map(json.dumps, calls)) + "\n", encoding="utf-8",
                                    capture_output=True, timeout=10, check=True)
            self.assertIn(pid, bridge.stdout)
            self.assertNotIn(token, bridge.stdout)
        with patch.multiple(server, _workspace=ws), patch.object(features, "h", server):
            for profile, document in (("default", "默认病历"), (pid, "成员病历")):
                with features.scope(profile):
                    docs = [source["record"]["text"] for source in features.context("合成提示") if source["kind"] == "document"]
                    self.assertEqual(docs, ["合成提示 " + document])
                    backup = server.backup_db(force=True)
                    self.assertEqual(backup.parent, ws.backups if profile == "default" else ws.backups / pid)

    def test_file_alias_cannot_cross_member_storage(self):
        self.write_config()
        ws = self.load_config()
        server.init_db(database=ws.db_path)
        with self.running(HEALTH_CONFIG=str(self.config)) as url:
            pid = self.request(url, "/api/profiles", method="POST", body={"name": "Synthetic member"})["id"]
            member_files = ws.member_db_path(pid).parent / "files"
            (member_files / "member.png").write_bytes(b"synthetic member photo")
            self.directory_link(ws.originals / "linked", member_files)
            self.request(url, "/api/originals/linked/member.png", status=404)
            self.assertEqual(self.request(url, "/api/originals"), [])
            self.assertEqual(self.request(url, "/files/member.png", profile=pid), b"synthetic member photo")


if __name__ == "__main__":
    unittest.main()

"""成员 organizer 扩展的临时库往返、冲突与隔离回归，全部使用虚构数据。"""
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

from backend.app.main import create_app


class OrganizerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "health.db"
        environment = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.database)})
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("HEALTH_CONFIG", None)

    def start(self):
        context = TestClient(create_app())
        client = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return client

    def version(self, client, headers=None):
        return client.get("/api/all", headers=headers or {}).json()["snapshotVersion"]

    def organizer(self, client, headers=None):
        return client.get("/api/all", headers=headers or {}).json()["organizer"]

    def put_organizer(self, client, patch_data, headers=None, version=None):
        headers = dict(headers or {})
        if version is None:
            version = self.version(client, headers)
        headers["X-Health-Version"] = version
        return client.put("/api/organizer", json=patch_data, headers=headers)

    def strip_organizer(self, kind, archive):
        """构造不含 organizer 的旧标准包。"""
        with zipfile.ZipFile(io.BytesIO(archive)) as z:
            entries = {name: z.read(name) for name in z.namelist()}
        manifest_name = "health-archive-standard.json"
        manifest = json.loads(entries[manifest_name])
        if kind == "csv":
            entries.pop("organizer.csv", None)
            (manifest.get("tables") or {}).pop("organizer", None)
            entries[manifest_name] = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
        else:
            with tempfile.TemporaryDirectory() as directory:
                for name in list(entries):
                    if not name.endswith(".db"):
                        continue
                    tmp = Path(directory) / "archive.db"
                    tmp.write_bytes(entries[name])
                    with closing(sqlite3.connect(tmp)) as db, db:
                        db.execute("DELETE FROM meta WHERE k='organizer'")
                    entries[name] = tmp.read_bytes()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for name, data in entries.items():
                z.writestr(name, data)
        return buf.getvalue()

    def test_partial_update_validation_conflict_and_meta_storage(self):
        client = self.start()
        self.assertEqual(self.organizer(client), {})
        initial = self.version(client)
        missing = client.put("/api/organizer", json={"themes": []})
        self.assertEqual(missing.status_code, 428, missing.text)
        stale = self.put_organizer(client, {"themes": []}, version="synthetic-stale")
        self.assertEqual(stale.status_code, 409, stale.text)

        expected = {
            "themes": [{"id": "theme-1", "name": "Synthetic theme"}],
            "medEvents": {"items": [{"id": "event-1", "title": "Synthetic event"}]},
            "preferences": {"density": "compact", "nested": {"a": 1, "b": 2}},
            "customKey": "synthetic",
        }
        first = self.put_organizer(client, expected)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertTrue(first.json()["ok"])
        first_version = first.json()["snapshotVersion"]
        self.assertNotEqual(first_version, initial)
        self.assertEqual(self.organizer(client), expected)
        conflict = self.put_organizer(client, {"themes": []}, version=initial)
        self.assertEqual(conflict.status_code, 409, conflict.text)
        self.assertEqual(self.organizer(client), expected)

        second = self.put_organizer(client, {
            "preferences": {"nested": {"a": 3}},
            "medEvents": None,
            "another_key": True,
        }, version=first_version)
        self.assertEqual(second.status_code, 200, second.text)
        second_version = second.json()["snapshotVersion"]
        expected2 = {
            "themes": expected["themes"],
            "preferences": {"nested": {"a": 3}},
            "customKey": "synthetic",
            "another_key": True,
        }
        self.assertEqual(self.organizer(client), expected2)

        for bad in (
            {"__proto__": {"polluted": True}},
            {"constructor": {"x": 1}},
            {"prototype": {"x": 1}},
            {"preferences": {"__proto__": {"polluted": True}}},
            {"bad key!": 1},
            {"big": "x" * (1024 * 1024)},
        ):
            with self.subTest(bad=list(bad)):
                rejected = self.put_organizer(client, bad, version=second_version)
                self.assertEqual(rejected.status_code, 400, rejected.text)
                self.assertEqual(self.version(client), second_version)
                self.assertEqual(self.organizer(client), expected2)

        not_object = self.put_organizer(client, ["synthetic"], version=second_version)
        self.assertIn(not_object.status_code, (400, 422), not_object.text)
        self.assertEqual(self.version(client), second_version)

        with closing(sqlite3.connect(self.database)) as db:
            raw = db.execute("SELECT v FROM meta WHERE k='organizer'").fetchone()[0]
            self.assertEqual(json.loads(raw), expected2)

    def test_json_and_standard_roundtrip_with_old_packages_and_merge(self):
        client = self.start()
        organizer = {
            "themes": [{"id": "t1", "name": "Synthetic theme"}],
            "medEvents": {"items": [{"id": "e1", "title": "Synthetic event"}]},
            "preferences": {"density": "compact", "nested": {"a": 1}},
        }
        saved = self.put_organizer(client, organizer)
        self.assertEqual(saved.status_code, 200, saved.text)

        exported = client.get("/api/export").json()
        self.assertEqual(exported["organizer"], organizer)
        json_member = client.post("/api/profiles", json={"name": "Synthetic JSON target"}).json()["id"]
        json_headers = {"X-Health-Profile": json_member}
        imported = client.post("/api/import", json=exported, headers={
            **json_headers, "X-Health-Version": self.version(client, json_headers),
        })
        self.assertEqual(imported.status_code, 200, imported.text)
        self.assertEqual(self.organizer(client, json_headers), organizer)

        old_json_member = client.post("/api/profiles", json={"name": "Synthetic old JSON"}).json()["id"]
        old_headers = {"X-Health-Profile": old_json_member}
        old_json = {key: value for key, value in exported.items() if key != "organizer"}
        old_imported = client.post("/api/import", json=old_json, headers={
            **old_headers, "X-Health-Version": self.version(client, old_headers),
        })
        self.assertEqual(old_imported.status_code, 200, old_imported.text)
        self.assertEqual(self.organizer(client, old_headers), {})

        for kind in ("csv", "sqlite"):
            with self.subTest(kind=kind):
                archive = client.get("/api/export/standard", params={"format": kind})
                self.assertEqual(archive.status_code, 200)
                target = f"std-{kind}"
                upload = {
                    "format": kind,
                    "fileBase64": base64.b64encode(archive.content).decode(),
                    "mappings": [{"sourceCode": "default", "targetCode": target,
                                  "targetName": "Synthetic target"}],
                }
                imported = client.post("/api/import/standard", json=upload)
                self.assertEqual(imported.status_code, 200, imported.text)
                target_headers = {"X-Health-Profile": target}
                self.assertEqual(self.organizer(client, target_headers), organizer)

                added = self.put_organizer(client, {"localOnly": "synthetic"},
                                           headers=target_headers)
                self.assertEqual(added.status_code, 200, added.text)
                merged_default = client.post("/api/import/standard", json=upload)
                self.assertEqual(merged_default.status_code, 200, merged_default.text)
                self.assertEqual(self.organizer(client, target_headers), {
                    **organizer, "localOnly": "synthetic",
                })
                replaced = client.post("/api/import/standard", json={
                    **upload, "mode": "replace",
                    "targetVersions": {target: self.version(client, target_headers)},
                })
                self.assertEqual(replaced.status_code, 200, replaced.text)
                self.assertEqual(self.organizer(client, target_headers), organizer)

                old_archive = self.strip_organizer(kind, archive.content)
                merge_member = client.post(
                    "/api/profiles", json={"name": "Synthetic old merge"}).json()["id"]
                merge_headers = {"X-Health-Profile": merge_member}
                seeded = self.put_organizer(client, {
                    "themes": [{"id": "target-theme"}], "localOnly": True,
                }, headers=merge_headers)
                self.assertEqual(seeded.status_code, 200, seeded.text)
                upload_old = {
                    "format": kind,
                    "fileBase64": base64.b64encode(old_archive).decode(),
                    "mappings": [{"sourceCode": "default", "targetCode": merge_member}],
                    "mode": "merge",
                }
                old_merged = client.post("/api/import/standard", json=upload_old)
                self.assertEqual(old_merged.status_code, 200, old_merged.text)
                self.assertEqual(self.organizer(client, merge_headers),
                                 {"themes": [{"id": "target-theme"}], "localOnly": True})

                upload_old["mode"] = "replace"
                upload_old["targetVersions"] = {merge_member: self.version(client, merge_headers)}
                old_replaced = client.post("/api/import/standard", json=upload_old)
                self.assertEqual(old_replaced.status_code, 200, old_replaced.text)
                self.assertEqual(self.organizer(client, merge_headers), {})
                upload_old.pop("targetVersions", None)

                new_merge_member = client.post(
                    "/api/profiles", json={"name": "Synthetic new merge"}).json()["id"]
                new_headers = {"X-Health-Profile": new_merge_member}
                seeded = self.put_organizer(client, {
                    "themes": [{"id": "keep-theme"}], "localOnly": True,
                }, headers=new_headers)
                self.assertEqual(seeded.status_code, 200, seeded.text)
                merge_upload = {
                    "format": kind,
                    "fileBase64": base64.b64encode(archive.content).decode(),
                    "mappings": [{"sourceCode": "default", "targetCode": new_merge_member}],
                    "mode": "merge",
                }
                for _ in range(2):
                    merged = client.post("/api/import/standard", json=merge_upload)
                    self.assertEqual(merged.status_code, 200, merged.text)
                self.assertEqual(self.organizer(client, new_headers), {
                    "themes": [{"id": "keep-theme"}, *organizer["themes"]],
                    "localOnly": True,
                    "medEvents": organizer["medEvents"],
                    "preferences": organizer["preferences"],
                })

    def test_standard_merge_organizer_arrays_by_id(self):
        client = self.start()
        source = {
            "themes": [
                {"id": "shared-theme", "name": "Synthetic source shared"},
                {"id": "source-theme", "name": "Synthetic source only"},
            ],
            "medEvents": [
                {"id": "shared-event", "title": "Synthetic source shared"},
                {"id": "source-event", "title": "Synthetic source only"},
            ],
            "preferences": {"density": "source"},
        }
        saved = self.put_organizer(client, source)
        self.assertEqual(saved.status_code, 200, saved.text)
        for kind in ("csv", "sqlite"):
            with self.subTest(kind=kind):
                archive = client.get("/api/export/standard", params={"format": kind})
                self.assertEqual(archive.status_code, 200)
                target = client.post(
                    "/api/profiles",
                    json={"name": f"Synthetic merge {kind}"}).json()["id"]
                headers = {"X-Health-Profile": target}
                seeded = self.put_organizer(client, {
                    "themes": [
                        {"id": "shared-theme", "name": "Synthetic target shared"},
                        {"id": "target-theme", "name": "Synthetic target only"},
                    ],
                    "medEvents": [
                        {"id": "shared-event", "title": "Synthetic target shared"},
                        {"id": "target-event", "title": "Synthetic target only"},
                    ],
                    "preferences": {"density": "target"},
                    "localOnly": True,
                }, headers=headers)
                self.assertEqual(seeded.status_code, 200, seeded.text)
                upload = {
                    "format": kind,
                    "fileBase64": base64.b64encode(archive.content).decode(),
                    "mappings": [{"sourceCode": "default", "targetCode": target,
                                  "targetName": "Synthetic merge target"}],
                    "mode": "merge",
                }
                expected = {
                    "themes": [
                        {"id": "shared-theme", "name": "Synthetic target shared"},
                        {"id": "target-theme", "name": "Synthetic target only"},
                        {"id": "source-theme", "name": "Synthetic source only"},
                    ],
                    "medEvents": [
                        {"id": "shared-event", "title": "Synthetic target shared"},
                        {"id": "target-event", "title": "Synthetic target only"},
                        {"id": "source-event", "title": "Synthetic source only"},
                    ],
                    "preferences": {"density": "target"},
                    "localOnly": True,
                }
                for _ in range(2):
                    merged = client.post("/api/import/standard", json=upload)
                    self.assertEqual(merged.status_code, 200, merged.text)
                    self.assertEqual(self.organizer(client, headers), expected)

    def test_member_isolation(self):
        client = self.start()
        saved = self.put_organizer(client, {
            "themes": [{"id": "default-theme"}],
            "preferences": {"owner": "default"},
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        default_version = saved.json()["snapshotVersion"]
        member = client.post("/api/profiles", json={"name": "Synthetic other"}).json()["id"]
        headers = {"X-Health-Profile": member}
        self.assertEqual(self.organizer(client, headers), {})
        cross = self.put_organizer(client, {"preferences": {"owner": "other"}},
                                   headers=headers, version=default_version)
        self.assertEqual(cross.status_code, 409, cross.text)

        other = self.put_organizer(client, {
            "themes": [{"id": "other-theme"}],
            "preferences": {"owner": "other"},
        }, headers=headers)
        self.assertEqual(other.status_code, 200, other.text)
        self.assertEqual(self.organizer(client), {
            "themes": [{"id": "default-theme"}],
            "preferences": {"owner": "default"},
        })
        self.assertEqual(self.organizer(client, headers), {
            "themes": [{"id": "other-theme"}],
            "preferences": {"owner": "other"},
        })
        self.assertEqual(client.get("/api/export", headers=headers).json()["organizer"], {
            "themes": [{"id": "other-theme"}],
            "preferences": {"owner": "other"},
        })
        deleted = self.put_organizer(client, {"preferences": None}, headers=headers)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self.organizer(client, headers), {"themes": [{"id": "other-theme"}]})
        self.assertEqual(self.organizer(client)["preferences"], {"owner": "default"})


if __name__ == "__main__":
    unittest.main()

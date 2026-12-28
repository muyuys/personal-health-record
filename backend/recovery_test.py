# -*- coding: utf-8 -*-
"""写前回退点、校验与恢复回归，全部使用临时工作区内的合成数据。"""
import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.routers import recovery as recovery_api


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "health.db"
        environment = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.database)})
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("HEALTH_CONFIG", None)

    def start(self):
        app = create_app()
        self.app = app
        context = TestClient(app)
        client = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return client

    def version(self, client, headers=None):
        return client.get("/api/all", headers=headers or {}).json()["snapshotVersion"]

    def record_path(self, ident):
        folder = self.database.parent / "backups" / "recovery"
        matches = list(folder.glob(f"*-{ident}.json"))
        self.assertEqual(len(matches), 1)
        return matches[0]

    def test_history_list_verify_and_restore_deleted_visit(self):
        client = self.start()
        saved = client.put("/api/reports", json=[
            {"id": "r1", "date": "2000-01-01", "title": "Synthetic"},
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        items = client.get("/api/recovery").json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["action"], "PUT /api/reports")
        self.assertEqual(items[0]["counts"]["reports"], 0)
        self.assertIsInstance(items[0]["id"], str)
        self.assertIsInstance(items[0]["at"], int)

        created = client.post("/api/visits", json={
            "date": "2000-01-01", "reportId": "r1", "chief": "Synthetic initial",
        })
        self.assertEqual(created.status_code, 201, created.text)
        vid = created.json()["item"]["id"]
        current = client.get(f"/api/visits/{vid}").json()
        updated = client.put(f"/api/visits/{vid}", json={
            "id": vid, "date": "2000-01-01", "reportId": "r1",
            "chief": "Synthetic updated", "expected_revision": current["revision"],
            "createdAt": current["createdAt"],
        })
        self.assertEqual(updated.status_code, 200, updated.text)
        deleted = client.delete(f"/api/visits/{vid}?expected_revision={updated.json()['revision']}")
        self.assertEqual(deleted.status_code, 204, deleted.text)
        self.assertEqual(client.get("/api/visits").json(), [])

        items = client.get("/api/recovery").json()["items"]
        self.assertEqual(
            [item["action"] for item in items[:4]],
            ["visit.delete", "visit.update", "visit.create", "PUT /api/reports"],
        )
        self.assertEqual(items[0]["counts"]["visits"], 1)
        target = items[0]
        checked = client.post("/api/recovery/verify", json={"id": target["id"]})
        self.assertEqual(checked.status_code, 200, checked.text)
        self.assertEqual(checked.json(), {"ok": True, "missing": 0, "counts": target["counts"]})

        self.assertEqual(client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }).status_code, 428)
        self.assertEqual(client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": False,
        }, headers={"X-Health-Version": self.version(client)}).status_code, 400)
        stale = client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }, headers={"X-Health-Version": "stale"})
        self.assertEqual(stale.status_code, 409, stale.text)

        before = self.version(client)
        restored = client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }, headers={"X-Health-Version": before})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertTrue(restored.json()["ok"])
        self.assertNotEqual(restored.json()["snapshotVersion"], before)
        visits = client.get("/api/visits").json()
        self.assertEqual(len(visits), 1)
        self.assertEqual(visits[0]["id"], vid)
        self.assertEqual(visits[0]["chief"], "Synthetic updated")
        self.assertEqual(visits[0]["reportIds"], ["r1"])
        items = client.get("/api/recovery").json()["items"]
        self.assertEqual(len(items), 5)
        self.assertEqual(items[0]["action"], "recovery.restore")
        self.assertEqual(items[0]["counts"]["visits"], 0)

    def test_attachment_reference_and_missing_attachment(self):
        client = self.start()
        raw = b"synthetic attachment"
        data_url = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
        saved = client.put("/api/reports", json=[
            {"id": "r1", "date": "2000-01-01", "title": "Synthetic", "file": data_url},
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        url = saved.json()["files"][0]
        name = url.rsplit("/", 1)[-1]
        folder = self.database.parent / "health_files"
        attachment = folder / name
        self.assertEqual(attachment.read_bytes(), raw)
        deleted = client.put("/api/reports", json=[], headers={
            "X-Health-Version": saved.json()["snapshotVersion"],
        })
        self.assertEqual(deleted.status_code, 200, deleted.text)

        target = client.get("/api/recovery").json()["items"][0]
        self.assertEqual(target["counts"]["reports"], 1)
        record_path = self.record_path(target["id"])
        stored = json.loads(record_path.read_text(encoding="utf-8"))
        self.assertEqual(stored["snapshot"]["reports"][0]["file"], f"/files/{name}")
        self.assertEqual(list(folder.iterdir()), [attachment])
        checked = client.post("/api/recovery/verify", json={"id": target["id"]}).json()
        self.assertEqual(checked, {"ok": True, "missing": 0, "counts": target["counts"]})

        attachment.unlink()
        checked = client.post("/api/recovery/verify", json={"id": target["id"]}).json()
        self.assertFalse(checked["ok"])
        self.assertEqual(checked["missing"], 1)
        self.assertEqual(checked["counts"], target["counts"])
        version = self.version(client)
        rejected = client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }, headers={"X-Health-Version": version})
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertNotIn("health_files", rejected.text)
        self.assertEqual(self.version(client), version)
        self.assertEqual(client.get("/api/all").json()["reports"], [])

        attachment.parent.mkdir(parents=True, exist_ok=True)
        attachment.write_bytes(raw)
        restored = client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }, headers={"X-Health-Version": version})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(client.get("/api/all").json()["reports"][0]["file"], f"/files/{name}")
        self.assertEqual(client.get(f"/files/{name}").content, raw)

    def test_keep_latest_twenty_and_daily_backup_untouched(self):
        client = self.start()
        daily_dir = self.database.parent / "backups"
        daily_dir.mkdir(parents=True, exist_ok=True)
        daily = daily_dir / "health-2000-01-01.db"
        daily.write_bytes(b"synthetic daily backup")
        rows = []
        for index in range(23):
            rows.append({"id": f"v-{index}", "date": "2000-01-01", "pulse": 60 + index})
            saved = client.put("/api/vitals", json=list(rows), headers={
                "X-Health-Version": self.version(client),
            })
            self.assertEqual(saved.status_code, 200, saved.text)
        items = client.get("/api/recovery").json()["items"]
        self.assertEqual(len(items), 20)
        self.assertEqual(items[-1]["counts"]["vitals"], 3)
        recovery_dir = daily_dir / "recovery"
        self.assertEqual(len([p for p in recovery_dir.iterdir() if p.suffix == ".json"]), 20)
        self.assertEqual(daily.read_bytes(), b"synthetic daily backup")

    def test_member_isolation_validation_and_failed_write(self):
        client = self.start()
        saved = client.put("/api/vitals", json=[
            {"id": "v1", "date": "2000-01-01", "pulse": 60},
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        target_id = client.get("/api/recovery").json()["items"][0]["id"]
        for bad in ("../health", f"{target_id}/../x", "A" * 32, "", None):
            with self.subTest(bad=bad):
                self.assertEqual(client.post("/api/recovery/verify", json={"id": bad}).status_code, 400)
        self.assertEqual(client.post("/api/recovery/verify", json={"id": "0" * 32}).status_code, 404)

        member = client.post("/api/profiles", json={"name": "Synthetic member"}).json()["id"]
        headers = {"X-Health-Profile": member}
        self.assertEqual(client.get("/api/recovery", headers=headers).json()["items"], [])
        self.assertEqual(client.post("/api/recovery/verify", headers=headers, json={
            "id": target_id,
        }).status_code, 404)
        self.assertEqual(client.post("/api/recovery/restore", headers=headers, json={
            "id": target_id, "confirm": True,
        }).status_code, 404)
        member_saved = client.put("/api/vitals", headers={
            **headers, "X-Health-Version": self.version(client, headers),
        }, json=[{"id": "m1", "date": "2000-01-01", "pulse": 70}])
        self.assertEqual(member_saved.status_code, 200, member_saved.text)
        self.assertEqual(len(client.get("/api/recovery", headers=headers).json()["items"]), 1)
        self.assertEqual(len(client.get("/api/recovery").json()["items"]), 1)

        before = len(client.get("/api/recovery").json()["items"])
        version = self.version(client)
        failed = client.put("/api/vitals", json=[
            {"id": "bad", "date": "2000-01-01", "pulse": "not-a-number"},
        ], headers={"X-Health-Version": version})
        self.assertEqual(failed.status_code, 400, failed.text)
        self.assertEqual(len(client.get("/api/recovery").json()["items"]), before)
        self.assertEqual(self.version(client), version)
        with patch.object(recovery_api, "_atomic_write", side_effect=OSError("synthetic /secret/path")):
            broken = client.put("/api/vitals", json=[], headers={"X-Health-Version": version})
        self.assertEqual(broken.status_code, 500, broken.text)
        self.assertNotIn("secret", broken.text)
        self.assertEqual(len(client.get("/api/recovery").json()["items"]), before)
        self.assertEqual(self.version(client), version)
        self.assertEqual(len(client.get("/api/all").json()["vitals"]), 1)

    def test_integrity_tamper_and_local_only_entry(self):
        client = self.start()
        saved = client.put("/api/reports", json=[
            {"id": "r1", "date": "2000-01-01", "title": "Synthetic"},
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        written = client.put("/api/vitals", json=[
            {"id": "v1", "date": "2000-01-01", "pulse": 60},
        ], headers={"X-Health-Version": saved.json()["snapshotVersion"]})
        self.assertEqual(written.status_code, 200, written.text)
        target = client.get("/api/recovery").json()["items"][0]
        self.assertEqual(target["counts"]["reports"], 1)
        path = self.record_path(target["id"])
        path.write_text(path.read_text(encoding="utf-8").replace("Synthetic", "Tampered"), encoding="utf-8")
        verified = client.post("/api/recovery/verify", json={"id": target["id"]})
        self.assertEqual(verified.status_code, 200, verified.text)
        self.assertEqual(verified.json(), {"ok": False, "missing": 0, "counts": {}})
        version = self.version(client)
        rejected = client.post("/api/recovery/restore", json={
            "id": target["id"], "confirm": True,
        }, headers={"X-Health-Version": version})
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual(self.version(client), version)

        self.app.state.deployed = True
        try:
            self.assertEqual(client.get("/api/recovery").status_code, 403)
            self.assertEqual(client.post("/api/recovery/verify", json={"id": target["id"]}).status_code, 403)
            self.assertEqual(client.post("/api/recovery/restore", json={
                "id": target["id"], "confirm": True,
            }).status_code, 403)
        finally:
            self.app.state.deployed = False

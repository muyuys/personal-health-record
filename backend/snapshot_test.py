"""批量写冲突、关系和备份回归，所有数据均在临时工作区生成。"""
import base64
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.main import create_app
from health_schema import LEGACY_VERSION, ensure_legacy


class SnapshotTests(unittest.TestCase):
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

    def test_conflict_concurrent_writes_and_legacy_client(self):
        client = self.start()
        version = client.get("/api/all").json()["snapshotVersion"]
        self.assertIsInstance(version, str)
        partition = {"X-Health-Profile": client.post("/api/profiles", json={"name": "Synthetic"}).json()["id"]}
        other_version = client.get("/api/all", headers=partition).json()["snapshotVersion"]
        self.assertNotEqual(version, other_version)
        self.assertEqual(client.put("/api/vitals", json=[], headers={
            **partition, "X-Health-Version": version,
        }).status_code, 409)

        barrier = Barrier(2)

        def write(index):
            barrier.wait(timeout=5)
            return client.put("/api/vitals", headers={"X-Health-Version": version}, json=[
                {"id": f"v-{index}", "date": "2000-01-01", "pulse": 60 + index},
            ])

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, (1, 2)))
        self.assertEqual(sorted(r.status_code for r in results), [200, 409])
        accepted = next(r.json() for r in results if r.status_code == 200)
        self.assertNotEqual(version, accepted["snapshotVersion"])
        snapshot = client.get("/api/all").json()
        self.assertEqual(snapshot["snapshotVersion"], accepted["snapshotVersion"])
        self.assertEqual(len(snapshot["vitals"]), 1)
        self.assertEqual(client.get("/api/all", headers=partition).json()["snapshotVersion"], other_version)

        with closing(sqlite3.connect(self.database)) as writer, writer:
            writer.execute("UPDATE vitals SET pulse=70")
        external_version = client.get("/api/all").json()["snapshotVersion"]
        self.assertNotEqual(external_version, accepted["snapshotVersion"])
        self.assertEqual(client.put("/api/state", json={}, headers={
            "X-Health-Version": accepted["snapshotVersion"],
        }).status_code, 409)

        legacy = client.put("/api/vitals", json=[])
        self.assertEqual(legacy.status_code, 200)
        self.assertEqual(client.put("/api/state", json={}, headers={
            "X-Health-Version": external_version,
        }).status_code, 409)
        self.assertEqual(client.put("/api/state", json={}, headers={"X-Health-Version": ""}).status_code, 409)

    def test_legacy_database_stays_at_legacy_version(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN")
            ensure_legacy(connection)
        client = self.start()
        self.assertEqual(client.get("/api/observations").json(), {"observations": []})
        version = client.get("/api/all").json()["snapshotVersion"]
        response = client.put("/api/todos", json=[], headers={"X-Health-Version": version})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotEqual(response.json()["snapshotVersion"], version)
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT v FROM schema_version").fetchone()[0], LEGACY_VERSION)

    def test_visit_report_and_follow_up_integrity(self):
        client = self.start()
        before_visit = client.get("/api/all").json()["snapshotVersion"]
        missing = client.post("/api/visits", json={"date": "2000-01-01", "reportIds": ["missing"]})
        self.assertEqual(missing.status_code, 400)
        reports = [{"id": "a", "date": "2000-01-01", "title": "Synthetic"}]
        self.assertEqual(client.put("/api/reports", json=reports).status_code, 200)
        visit = client.post("/api/visits", json={"date": "2000-01-01", "reportId": "a"}).json()["item"]
        vid = visit["id"]
        self.assertEqual(visit["reportIds"], ["a"])
        self.assertEqual(client.put("/api/state", json={}, headers={"X-Health-Version": before_visit}).status_code, 409)
        self.assertEqual(client.put("/api/history", json={"medications": [
            {"id": "m", "name": "Synthetic", "visitId": vid},
        ]}).status_code, 200)
        self.assertEqual(client.put("/api/todos", json=[
            {"id": "t", "text": "Synthetic", "visitId": vid},
        ]).status_code, 200)
        self.assertEqual(client.put("/api/reports", json=[]).status_code, 200)
        self.assertEqual(client.get(f"/api/visits/{vid}").json()["reportIds"], [])
        self.assertEqual(client.delete(f"/api/visits/{vid}?expected_revision=0").status_code, 409)
        current = client.get(f"/api/visits/{vid}").json()["revision"]
        self.assertEqual(client.delete(f"/api/visits/{vid}?expected_revision={current}").status_code, 204)
        snap = client.get("/api/all").json()
        self.assertEqual(snap["medications"][0]["visitId"], "")
        self.assertEqual(snap["todoItems"][0]["visitId"], "")
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM visit_reports").fetchone()[0], 0)

    def test_failed_import_keeps_version_and_attachment(self):
        client = self.start()
        original = {"id": "r", "date": "2000-01-01", "title": "Synthetic", "file": data_url(b"original")}
        saved = client.put("/api/reports", json=[original]).json()
        version = saved["snapshotVersion"]
        failed = client.post("/api/import", json={
            "reports": [{**original, "file": data_url(b"replacement")}],
            "labs": [{"name": "invalid record"}],
        })
        self.assertEqual(failed.status_code, 400, failed.text)
        self.assertEqual(client.get("/api/all").json()["snapshotVersion"], version)
        self.assertEqual(client.get(saved["files"][0]).content, b"original")
        member = client.post("/api/profiles", json={"name": "Synthetic attachment member"}).json()["id"]
        attachment = saved["files"][0] + f"?profile={member}"
        foreign = client.put("/api/reports", json=[{**original, "file": attachment}])
        self.assertEqual(foreign.status_code, 400)
        self.assertEqual(client.get("/api/all").json()["snapshotVersion"], version)

    def test_observations_and_export_reimport(self):
        client = self.start()
        reports = [{"id": rid, "date": "2000-01-01", "title": "Synthetic"} for rid in ("a", "b")]
        self.assertEqual(client.put("/api/reports", json=reports).status_code, 200)
        base = {"date": "2000-01-01", "category": "synthetic", "name": "Synthetic analyte", "unit": "mg/L"}
        rows = [
            {**base, "id": "lab-a", "reportId": "a", "value": 0, "comparator": "<=",
             "context": {"specimen": "synthetic"}, "extension": {"labels": [None, True, ""]}},
            {**base, "id": "lab-b", "reportId": "b", "value": None, "qualitative": "阴性"},
        ]
        written = client.put("/api/labs", json=rows)
        self.assertEqual(written.status_code, 200, written.text)
        observations = client.get("/api/observations").json()["observations"]
        self.assertEqual({row["reportId"] for row in observations}, {"a", "b"})
        self.assertEqual(next(row for row in observations if row["reportId"] == "a")["value"], 0)
        self.assertIsNone(next(row for row in observations if row["reportId"] == "b")["value"])
        self.assertEqual(client.put("/api/diet-days", json=[{
            "id": "diet-a", "date": "2000-01-01", "photo": {"lunch": data_url(b"meal")},
        }]).status_code, 200)
        exported = client.get("/api/export").json()
        member = client.post("/api/profiles", json={"name": "Synthetic JSON target"}).json()["id"]
        headers = {"X-Health-Profile": member}
        self.assertEqual(client.get("/api/observations", headers=headers).json(), {"observations": []})
        response = client.post("/api/import", json=exported, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn(data_url(b"meal"), str(client.get("/api/export", headers=headers).json()["dietDays"][0]["photo"]))

        for kind in ("csv", "sqlite"):
            with self.subTest(kind=kind):
                archive = client.get("/api/export/standard", params={"format": kind})
                self.assertEqual(archive.status_code, 200, archive.text[:300] if archive.status_code != 200 else "")
                upload = {"format": kind, "fileBase64": base64.b64encode(archive.content).decode(),
                          "mappings": [{"sourceCode": "default", "targetCode": kind, "targetName": "Synthetic target"}]}
                for _ in range(2):
                    imported = client.post("/api/import/standard", json=upload)
                    self.assertEqual(imported.status_code, 200, imported.text)
                imported_labs = client.get("/api/all", params={"profile": kind}).json()["labs"]
                by_id = {row["id"]: row for row in imported_labs}
                self.assertEqual(len(by_id), 2)
                self.assertEqual(by_id["lab-a"]["value"], 0)
                self.assertEqual(by_id["lab-a"]["comparator"], "<=")
                self.assertEqual(by_id["lab-a"]["extension"], {"labels": [None, True, ""]})
                self.assertIsNone(by_id["lab-b"]["value"])


def data_url(raw):
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")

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

from backend.app import standard_io
from backend.app.main import create_app
from backend.app.routers import recovery as recovery_api
from Tools.schema_upgrade import LEGACY_VERSION, ensure_legacy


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

    def snapshot_version(self, client, headers=None):
        return client.get("/api/all", headers=headers or {}).json()["snapshotVersion"]

    def test_conflict_concurrent_writes_and_required_version(self):
        client = self.start()
        version = self.snapshot_version(client)
        self.assertIsInstance(version, str)
        partition = {"X-Health-Profile": client.post("/api/profiles", json={"name": "Synthetic"}).json()["id"]}
        other_version = self.snapshot_version(client, partition)
        self.assertNotEqual(version, other_version)
        self.assertEqual(client.put("/api/vitals", json=[], headers={
            **partition, "X-Health-Version": version,
        }).status_code, 409)

        for headers in ({}, {"X-Health-Version": ""}, {"X-Health-Version": "   "}):
            with self.subTest(headers=headers):
                rejected = client.put("/api/vitals", headers=headers, json=[
                    {"id": "v-no-version", "date": "2000-01-01", "pulse": 60},
                ])
                self.assertEqual(rejected.status_code, 428, rejected.text)
        snapshot = client.get("/api/all").json()
        self.assertEqual(snapshot["snapshotVersion"], version)
        self.assertEqual(snapshot["vitals"], [])
        self.assertEqual(self.snapshot_version(client, partition), other_version)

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
        self.assertEqual(self.snapshot_version(client, partition), other_version)

        with closing(sqlite3.connect(self.database)) as writer, writer:
            writer.execute("UPDATE vitals SET pulse=70")
        external_version = self.snapshot_version(client)
        self.assertNotEqual(external_version, accepted["snapshotVersion"])
        self.assertEqual(client.put("/api/state", json={}, headers={
            "X-Health-Version": accepted["snapshotVersion"],
        }).status_code, 409)

        for headers in ({}, {"X-Health-Version": ""}, {"X-Health-Version": "   "}):
            with self.subTest(stale_headers=headers):
                rejected = client.put("/api/state", json={"done": {"untouched": True}}, headers=headers)
                self.assertEqual(rejected.status_code, 428, rejected.text)
        self.assertEqual(self.snapshot_version(client), external_version)

        accepted = client.put("/api/vitals", json=[], headers={"X-Health-Version": external_version})
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertNotEqual(accepted.json()["snapshotVersion"], external_version)
        self.assertEqual(client.put("/api/state", json={}, headers={
            "X-Health-Version": external_version,
        }).status_code, 409)

    def test_legacy_database_is_disconnected_at_startup(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN")
            ensure_legacy(connection)
        client = self.start()
        runtime = client.get("/api/runtime").json()
        self.assertEqual(runtime["workspace"], {"connected": False, "id": "", "name": ""})
        self.assertFalse(any(runtime["capabilities"].values()))
        for route in ("/api/all", "/api/observations", "/api/visits"):
            with self.subTest(route=route):
                self.assertEqual(client.get(route).status_code, 503)
        self.assertEqual(client.put("/api/todos", json=[], headers={
            "X-Health-Version": "stale",
        }).status_code, 503)
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT v FROM schema_version").fetchone()[0], LEGACY_VERSION)

    def test_incomplete_v3_and_old_member_prevent_startup(self):
        with TestClient(create_app()) as client:
            pid = client.post("/api/profiles", json={"name": "Synthetic"}).json()["id"]
        member = self.database.parent / "health_members" / pid / "health.db"
        with closing(sqlite3.connect(member)) as db, db:
            db.execute("DROP TRIGGER health_observe_labs_insert")
        for version in (3, 2, 77):
            with closing(sqlite3.connect(member)) as db, db:
                db.execute("UPDATE schema_version SET v=?", (version,))
            before = [path.read_bytes() for path in (self.database, member)]
            with TestClient(create_app()) as client:
                response = client.get("/api/all")
                self.assertEqual(response.status_code, 503)
                self.assertIn("health_upgrade", response.json()["detail"])
            self.assertEqual(before, [path.read_bytes() for path in (self.database, member)])

    def test_standard_sqlite_rejects_legacy_package(self):
        client = self.start()
        legacy_path = self.database.with_name("legacy-package.db")
        with closing(sqlite3.connect(legacy_path)) as connection, connection:
            connection.execute("BEGIN")
            ensure_legacy(connection)
        raw = legacy_path.read_bytes()
        upload = {"format": "sqlite", "fileBase64": base64.b64encode(raw).decode()}
        preview = client.post("/api/import/standard/preview", json=upload)
        self.assertEqual(preview.status_code, 400, preview.text)
        self.assertIn("离线升级", preview.json()["detail"])
        upload["mappings"] = [{"sourceCode": "default", "targetCode": "legacy", "targetName": "Synthetic target"}]
        rejected = client.post("/api/import/standard", json=upload)
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertIn("离线升级", rejected.json()["detail"])
        self.assertNotIn("legacy", {item["id"] for item in client.get("/api/profiles").json()["profiles"]})
        self.assertEqual(legacy_path.read_bytes(), raw)
        with closing(sqlite3.connect(legacy_path)) as connection:
            self.assertEqual(connection.execute("SELECT v FROM schema_version").fetchone()[0], LEGACY_VERSION)

    def test_visit_report_and_follow_up_integrity(self):
        client = self.start()
        before_visit = self.snapshot_version(client)
        missing = client.post("/api/visits", json={"date": "2000-01-01", "reportIds": ["missing"]})
        self.assertEqual(missing.status_code, 400)
        reports = [{"id": "a", "date": "2000-01-01", "title": "Synthetic"}]
        saved = client.put("/api/reports", json=reports, headers={"X-Health-Version": before_visit})
        self.assertEqual(saved.status_code, 200, saved.text)
        version = saved.json()["snapshotVersion"]
        visit = client.post("/api/visits", json={"date": "2000-01-01", "reportId": "a"}).json()["item"]
        vid = visit["id"]
        self.assertEqual(visit["reportIds"], ["a"])
        self.assertEqual(client.put("/api/state", json={}, headers={"X-Health-Version": before_visit}).status_code, 409)
        version = self.snapshot_version(client)
        history = client.put("/api/history", json={"medications": [
            {"id": "m", "name": "Synthetic", "visitId": vid},
        ]}, headers={"X-Health-Version": version})
        self.assertEqual(history.status_code, 200, history.text)
        version = history.json()["snapshotVersion"]
        todos = client.put("/api/todos", json=[
            {"id": "t", "text": "Synthetic", "visitId": vid},
        ], headers={"X-Health-Version": version})
        self.assertEqual(todos.status_code, 200, todos.text)
        version = todos.json()["snapshotVersion"]
        cleared = client.put("/api/reports", json=[], headers={"X-Health-Version": version})
        self.assertEqual(cleared.status_code, 200, cleared.text)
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
        saved = client.put("/api/reports", json=[original], headers={
            "X-Health-Version": self.snapshot_version(client),
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        version = saved.json()["snapshotVersion"]
        missing = client.post("/api/import", json={"reports": []})
        self.assertEqual(missing.status_code, 428, missing.text)
        self.assertEqual(self.snapshot_version(client), version)
        failed = client.post("/api/import", json={
            "reports": [{**original, "file": data_url(b"replacement")}],
            "labs": [{"name": "invalid record"}],
        }, headers={"X-Health-Version": version})
        self.assertEqual(failed.status_code, 400, failed.text)
        self.assertEqual(self.snapshot_version(client), version)
        self.assertEqual(client.get(saved.json()["files"][0]).content, b"original")
        member = client.post("/api/profiles", json={"name": "Synthetic attachment member"}).json()["id"]
        attachment = saved.json()["files"][0] + f"?profile={member}"
        foreign = client.put("/api/reports", json=[{**original, "file": attachment}], headers={
            "X-Health-Version": version,
        })
        self.assertEqual(foreign.status_code, 400)
        self.assertEqual(self.snapshot_version(client), version)

    def test_observations_and_export_reimport(self):
        client = self.start()
        reports = [{"id": rid, "date": "2000-01-01", "title": "Synthetic"} for rid in ("a", "b")]
        saved = client.put("/api/reports", json=reports, headers={
            "X-Health-Version": self.snapshot_version(client),
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        base = {"date": "2000-01-01", "category": "synthetic", "name": "Synthetic analyte", "unit": "mg/L"}
        rows = [
            {**base, "id": "lab-a", "reportId": "a", "value": 0, "comparator": "<=",
             "context": {"specimen": "synthetic"}, "extension": {"labels": [None, True, ""]}},
            {**base, "id": "lab-b", "reportId": "b", "value": None, "qualitative": "阴性"},
        ]
        written = client.put("/api/labs", json=rows, headers={
            "X-Health-Version": saved.json()["snapshotVersion"],
        })
        self.assertEqual(written.status_code, 200, written.text)
        observations = client.get("/api/observations").json()["observations"]
        self.assertEqual({row["reportId"] for row in observations}, {"a", "b"})
        self.assertEqual(next(row for row in observations if row["reportId"] == "a")["value"], 0)
        self.assertIsNone(next(row for row in observations if row["reportId"] == "b")["value"])
        diet = client.put("/api/diet-days", json=[{
            "id": "diet-a", "date": "2000-01-01", "photo": {"lunch": data_url(b"meal")},
        }], headers={"X-Health-Version": written.json()["snapshotVersion"]})
        self.assertEqual(diet.status_code, 200, diet.text)
        exported_response = client.get("/api/export")
        self.assertEqual(exported_response.status_code, 200, exported_response.text)
        self.assertEqual(exported_response.headers["Content-Type"], "application/json")
        self.assertEqual(
            exported_response.headers["Content-Disposition"],
            'attachment; filename="health-archive.json"',
        )
        self.assertEqual(exported_response.headers["Cache-Control"], "no-store")
        exported = exported_response.json()
        self.assertEqual(exported["format"], "health-archive")
        member = client.post("/api/profiles", json={"name": "Synthetic JSON target"}).json()["id"]
        headers = {"X-Health-Profile": member}
        self.assertEqual(client.get("/api/observations", headers=headers).json(), {"observations": []})
        response = client.post("/api/import", json=exported, headers={
            **headers, "X-Health-Version": self.snapshot_version(client, headers),
        })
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

    def test_standard_replace_preview_versions_history_and_attachment_recovery(self):
        client = self.start()
        pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"
        pdf_url = "data:application/pdf;base64," + base64.b64encode(pdf).decode("ascii")
        saved = client.put("/api/reports", json=[
            {"id": "r-pdf", "date": "2000-01-01", "title": "Synthetic report", "file": pdf_url},
        ], headers={"X-Health-Version": self.snapshot_version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        version = saved.json()["snapshotVersion"]
        old = client.put("/api/history", json={
            "medications": [{"id": "m1", "name": "Synthetic old drug", "startDate": "2000-01-01"}],
        }, headers={"X-Health-Version": version})
        self.assertEqual(old.status_code, 200, old.text)
        version = old.json()["snapshotVersion"]

        archive = client.get("/api/export/standard", params={"format": "csv"})
        self.assertEqual(archive.status_code, 200)
        upload = {"format": "csv", "fileBase64": base64.b64encode(archive.content).decode("ascii")}

        edited = client.put("/api/history", json={
            "medications": [{"id": "m1", "name": "Synthetic latest drug", "startDate": "2000-01-01"}],
        }, headers={"X-Health-Version": version})
        self.assertEqual(edited.status_code, 200, edited.text)
        latest_version = edited.json()["snapshotVersion"]

        preview = client.post("/api/import/standard/preview", json=upload)
        self.assertEqual(preview.status_code, 200, preview.text)
        preview_body = preview.json()
        member_info = next(m for m in preview_body["members"] if m["code"] == "default")
        self.assertEqual(member_info["snapshotVersion"], latest_version)
        self.assertEqual(member_info["attachmentCount"], 1)
        self.assertEqual(member_info["attachments"], {"reports": 1, "dietDays": 0, "total": 1})
        self.assertEqual(self.snapshot_version(client), latest_version)

        mappings = [{"sourceCode": "default", "targetCode": "default"}]
        missing = client.post("/api/import/standard", json={
            **upload, "mappings": mappings, "mode": "replace",
        })
        self.assertEqual(missing.status_code, 400, missing.text)
        stale = client.post("/api/import/standard", json={
            **upload, "mappings": mappings, "mode": "replace",
            "targetVersions": {"default": "synthetic-stale"},
        })
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(self.snapshot_version(client), latest_version)
        self.assertEqual(client.get("/api/all").json()["medications"][0]["name"], "Synthetic latest drug")

        replaced = client.post("/api/import/standard", json={
            **upload, "mappings": mappings, "mode": "replace",
            "targetVersions": {"default": latest_version},
        })
        self.assertEqual(replaced.status_code, 200, replaced.text)
        overwritten = client.get("/api/all").json()
        self.assertEqual(overwritten["medications"][0]["name"], "Synthetic old drug")
        self.assertEqual(overwritten["reports"][0]["file"], "")

        items = client.get("/api/recovery").json()["items"]
        self.assertEqual(items[0]["action"], "POST /api/import/standard")
        self.assertEqual(items[0]["counts"]["reports"], 1)
        self.assertEqual(items[0]["counts"]["medications"], 1)
        checked = client.post("/api/recovery/verify", json={"id": items[0]["id"]})
        self.assertEqual(checked.status_code, 200, checked.text)
        self.assertEqual(checked.json()["missing"], 0)
        self.assertTrue(checked.json()["ok"])
        restored = client.post("/api/recovery/restore", json={
            "id": items[0]["id"], "confirm": True,
        }, headers={"X-Health-Version": overwritten["snapshotVersion"]})
        self.assertEqual(restored.status_code, 200, restored.text)
        after = client.get("/api/all").json()
        self.assertEqual(after["medications"][0]["name"], "Synthetic latest drug")
        file_url = after["reports"][0]["file"]
        self.assertTrue(file_url.startswith("/files/") and file_url.endswith(".pdf"), file_url)
        served = client.get(file_url)
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served.content, pdf)

    def test_standard_replace_all_targets_duplicate_mapping_and_history_failure(self):
        client = self.start()
        first = client.put("/api/history", json={
            "medications": [{"id": "m-src-a", "name": "Synthetic source A"}],
        }, headers={"X-Health-Version": self.snapshot_version(client)})
        self.assertEqual(first.status_code, 200, first.text)
        source_b = client.post("/api/profiles", json={"name": "Synthetic source B"}).json()["id"]
        source_b_headers = {"X-Health-Profile": source_b}
        second = client.put("/api/history", json={
            "medications": [{"id": "m-src-b", "name": "Synthetic source B"}],
        }, headers={**source_b_headers, "X-Health-Version": self.snapshot_version(client, source_b_headers)})
        self.assertEqual(second.status_code, 200, second.text)
        archive = client.get("/api/export/standard", params={"format": "csv"})
        self.assertEqual(archive.status_code, 200)
        upload = {"format": "csv", "fileBase64": base64.b64encode(archive.content).decode("ascii")}

        target_a = client.post("/api/profiles", json={"name": "Synthetic target A"}).json()["id"]
        target_b = client.post("/api/profiles", json={"name": "Synthetic target B"}).json()["id"]
        target_a_headers = {"X-Health-Profile": target_a}
        target_b_headers = {"X-Health-Profile": target_b}

        def seed(pid, headers, name):
            written = client.put("/api/history", json={
                "medications": [{"id": "m-target", "name": name}],
            }, headers={**headers, "X-Health-Version": self.snapshot_version(client, headers)})
            self.assertEqual(written.status_code, 200, written.text)
            return written.json()["snapshotVersion"]

        seed(target_a, target_a_headers, "Synthetic target A data")
        seed(target_b, target_b_headers, "Synthetic target B data")
        preview = client.post("/api/import/standard/preview", json=upload)
        self.assertEqual(preview.status_code, 200, preview.text)
        members = {item["code"]: item for item in preview.json()["members"]}
        version_a = members[target_a]["snapshotVersion"]
        version_b = members[target_b]["snapshotVersion"]

        def med(pid, headers):
            return client.get("/api/all", headers=headers).json()["medications"][0]["name"]

        duplicate_target = client.post("/api/import/standard", json={
            **upload, "mode": "replace",
            "mappings": [
                {"sourceCode": "default", "targetCode": target_a},
                {"sourceCode": source_b, "targetCode": target_a},
            ],
            "targetVersions": {target_a: version_a},
        })
        self.assertEqual(duplicate_target.status_code, 400, duplicate_target.text)
        duplicate_source = client.post("/api/import/standard", json={
            **upload, "mode": "replace",
            "mappings": [
                {"sourceCode": "default", "targetCode": target_a},
                {"sourceCode": "default", "targetCode": target_b},
            ],
            "targetVersions": {target_a: version_a, target_b: version_b},
        })
        self.assertEqual(duplicate_source.status_code, 400, duplicate_source.text)
        self.assertEqual(med(target_a, target_a_headers), "Synthetic target A data")
        self.assertEqual(med(target_b, target_b_headers), "Synthetic target B data")

        changed_version_b = seed(target_b, target_b_headers, "Synthetic target B changed")
        stale = client.post("/api/import/standard", json={
            **upload, "mode": "replace",
            "mappings": [
                {"sourceCode": "default", "targetCode": target_a},
                {"sourceCode": source_b, "targetCode": target_b},
            ],
            "targetVersions": {target_a: version_a, target_b: version_b},
        })
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(self.snapshot_version(client, target_a_headers), version_a)
        self.assertEqual(med(target_a, target_a_headers), "Synthetic target A data")
        self.assertEqual(med(target_b, target_b_headers), "Synthetic target B changed")

        fresh = client.post("/api/import/standard/preview", json=upload).json()
        fresh_members = {item["code"]: item for item in fresh["members"]}
        fresh_versions = {
            target_a: fresh_members[target_a]["snapshotVersion"],
            target_b: fresh_members[target_b]["snapshotVersion"],
        }
        before_a = len(client.get("/api/recovery", headers=target_a_headers).json()["items"])
        before_b = len(client.get("/api/recovery", headers=target_b_headers).json()["items"])
        original_atomic = recovery_api._atomic_write

        def fail_on_second(workspace, directory, target, raw):
            if target_b in str(target):
                raise OSError("synthetic /secret/path")
            return original_atomic(workspace, directory, target, raw)

        with patch.object(recovery_api, "_atomic_write", side_effect=fail_on_second):
            blocked = client.post("/api/import/standard", json={
                **upload, "mode": "replace",
                "mappings": [
                    {"sourceCode": "default", "targetCode": target_a},
                    {"sourceCode": source_b, "targetCode": target_b},
                ],
                "targetVersions": fresh_versions,
            })
        self.assertEqual(blocked.status_code, 500, blocked.text)
        self.assertNotIn("secret", blocked.text)
        self.assertEqual(self.snapshot_version(client, target_a_headers), version_a)
        self.assertEqual(self.snapshot_version(client, target_b_headers), changed_version_b)
        self.assertEqual(med(target_a, target_a_headers), "Synthetic target A data")
        self.assertEqual(med(target_b, target_b_headers), "Synthetic target B changed")
        self.assertEqual(len(client.get("/api/recovery", headers=target_a_headers).json()["items"]), before_a)
        self.assertEqual(len(client.get("/api/recovery", headers=target_b_headers).json()["items"]), before_b)

        replaced = client.post("/api/import/standard", json={
            **upload, "mode": "replace",
            "mappings": [
                {"sourceCode": "default", "targetCode": target_a},
                {"sourceCode": source_b, "targetCode": target_b},
            ],
            "targetVersions": fresh_versions,
        })
        self.assertEqual(replaced.status_code, 200, replaced.text)
        self.assertEqual(med(target_a, target_a_headers), "Synthetic source A")
        self.assertEqual(med(target_b, target_b_headers), "Synthetic source B")
        for headers in (target_a_headers, target_b_headers):
            items = client.get("/api/recovery", headers=headers).json()["items"]
            self.assertEqual(items[0]["action"], "POST /api/import/standard")
            self.assertEqual(items[0]["counts"]["medications"], 1)
            verified = client.post("/api/recovery/verify", headers=headers, json={"id": items[0]["id"]})
            self.assertEqual(verified.status_code, 200, verified.text)
            self.assertEqual(verified.json()["missing"], 0)


    def test_standard_replace_creates_new_member_without_history(self):
        client = self.start()
        saved = client.put("/api/history", json={
            "medications": [{"id": "m-new", "name": "Synthetic replace new"}],
        }, headers={"X-Health-Version": self.snapshot_version(client)})
        self.assertEqual(saved.status_code, 200, saved.text)
        archive = client.get("/api/export/standard", params={"format": "csv"})
        upload = {"format": "csv", "fileBase64": base64.b64encode(archive.content).decode("ascii")}
        target = "replace-new-member"
        imported = client.post("/api/import/standard", json={
            **upload, "mode": "replace",
            "mappings": [{"sourceCode": "default", "targetCode": target, "targetName": "Synthetic new"}],
        })
        self.assertEqual(imported.status_code, 200, imported.text)
        headers = {"X-Health-Profile": target}
        self.assertEqual(
            client.get("/api/all", headers=headers).json()["medications"][0]["name"],
            "Synthetic replace new",
        )
        self.assertIn(target, {item["id"] for item in client.get("/api/profiles").json()["profiles"]})
        self.assertEqual(client.get("/api/recovery", headers=headers).json()["items"], [])

    def test_standard_replace_aborts_before_any_write_when_history_missing(self):
        client = self.start()
        first = client.put("/api/history", json={
            "medications": [{"id": "m-a", "name": "Synthetic existing"}],
        }, headers={"X-Health-Version": self.snapshot_version(client)})
        self.assertEqual(first.status_code, 200, first.text)
        version = first.json()["snapshotVersion"]
        source_b = client.post("/api/profiles", json={"name": "Synthetic source B"}).json()["id"]
        source_b_headers = {"X-Health-Profile": source_b}
        second = client.put("/api/history", json={
            "medications": [{"id": "m-b", "name": "Synthetic source B"}],
        }, headers={**source_b_headers, "X-Health-Version": self.snapshot_version(client, source_b_headers)})
        self.assertEqual(second.status_code, 200, second.text)
        archive = client.get("/api/export/standard", params={"format": "csv"})
        upload = {"format": "csv", "fileBase64": base64.b64encode(archive.content).decode("ascii")}
        with patch.object(recovery_api, "save_before_write", return_value=None):
            blocked = client.post("/api/import/standard", json={
                **upload, "mode": "replace",
                "mappings": [
                    {"sourceCode": "default", "targetCode": "replace-new-target", "targetName": "Synthetic new"},
                    {"sourceCode": source_b, "targetCode": "default"},
                ],
                "targetVersions": {"default": version},
            })
        self.assertEqual(blocked.status_code, 500, blocked.text)
        self.assertEqual(client.get("/api/all").json()["medications"][0]["name"], "Synthetic existing")
        self.assertNotIn(
            "replace-new-target",
            {item["id"] for item in client.get("/api/profiles").json()["profiles"]},
        )
        self.assertEqual(self.snapshot_version(client), version)

    def test_standard_replace_new_member_conflicts_if_created_concurrently(self):
        client = self.start()
        archive = client.get("/api/export/standard", params={"format": "csv"})
        upload = {"format": "csv", "fileBase64": base64.b64encode(archive.content).decode("ascii")}
        target = "racing-target"
        original_member = standard_io.hf.member
        seen = []

        def racing_member(pid):
            if pid == target:
                seen.append(pid)
                if len(seen) >= 3:
                    return {"id": pid, "name": "Synthetic raced", "relation": ""}
                return None
            return original_member(pid)

        with patch.object(standard_io.hf, "member", side_effect=racing_member):
            rejected = client.post("/api/import/standard", json={
                **upload, "mode": "replace",
                "mappings": [{"sourceCode": "default", "targetCode": target, "targetName": "Synthetic new"}],
            })
        self.assertEqual(rejected.status_code, 409, rejected.text)
        self.assertEqual(len(seen), 3)
        self.assertNotIn(target, {item["id"] for item in client.get("/api/profiles").json()["profiles"]})


def data_url(raw):
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")

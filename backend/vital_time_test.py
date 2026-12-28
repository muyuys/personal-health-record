"""体征测量时间持久化回归，所有数据均在临时工作区生成。"""
import base64
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import health_schema
from backend.app.main import create_app

VITALS_COLUMNS = [
    "id", "date", "systolic", "diastolic", "pulse", "temperature",
    "spo2", "glucose", "glucose_tag", "note", "created_at",
]


class VitalTimeTests(unittest.TestCase):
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

    def save_vitals(self, client, rows, headers=None):
        headers = dict(headers or {})
        headers["X-Health-Version"] = self.version(client, headers)
        return client.put("/api/vitals", json=rows, headers=headers)

    def pulse_observations(self, client, headers=None):
        return {
            row["originId"]: row
            for row in client.get("/api/observations", headers=headers or {}).json()["observations"]
            if row["metricId"] == "vitals.pulse"
        }

    def test_measured_time_persists_and_observations_reflect_it(self):
        client = self.start()
        saved = self.save_vitals(client, [
            {"id": "v1", "date": "2000-01-02", "pulse": 60, "measuredTime": "08:30"},
            {"id": "v2", "date": "2000-01-02", "pulse": 61},
        ])
        self.assertEqual(saved.status_code, 200, saved.text)
        rows = {row["id"]: row for row in client.get("/api/all").json()["vitals"]}
        self.assertEqual(rows["v1"]["measuredTime"], "08:30")
        self.assertEqual(rows["v2"].get("measuredTime") or "", "")
        pulse = self.pulse_observations(client)
        self.assertEqual((pulse["v1"]["observedAt"], pulse["v1"]["timePrecision"]),
                         ("2000-01-02T08:30", "minute"))
        self.assertEqual((pulse["v2"]["observedAt"], pulse["v2"]["timePrecision"]),
                         ("2000-01-02", "day"))
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT v FROM schema_version").fetchone()[0], 3)
            columns = [row[1] for row in db.execute("PRAGMA table_info(vitals)")]
            self.assertEqual(columns, VITALS_COLUMNS)
            prefix = health_schema.VITAL_TIME_PREFIX
            stored = dict(db.execute("SELECT k,v FROM meta WHERE substr(k,1,?)=?", (len(prefix), prefix)))
            self.assertEqual(stored, {prefix + "v1": "08:30"})

    def test_missing_keeps_empty_clears_delete_clears_and_invalid_rejected(self):
        client = self.start()
        base = {"id": "v1", "date": "2000-01-02", "pulse": 60}
        self.assertEqual(self.save_vitals(client, [{**base, "measuredTime": "08:30"}]).status_code, 200)
        saved = self.save_vitals(client, [base])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(client.get("/api/all").json()["vitals"][0]["measuredTime"], "08:30")
        pulse = self.pulse_observations(client)
        self.assertEqual(pulse["v1"]["observedAt"], "2000-01-02T08:30")
        self.assertEqual(pulse["v1"]["timePrecision"], "minute")

        for invalid in ("8:30", "24:00", "12:60", "12:30:00", " 08:30", "08:30 ",
                        "１２:３０", None, 830, True):
            with self.subTest(invalid=invalid):
                version = self.version(client)
                rejected = client.put("/api/vitals", json=[{**base, "measuredTime": invalid}],
                                      headers={"X-Health-Version": version})
                self.assertEqual(rejected.status_code, 400, rejected.text)
                self.assertEqual(self.version(client), version)
                self.assertEqual(client.get("/api/all").json()["vitals"][0]["measuredTime"], "08:30")

        cleared = self.save_vitals(client, [{**base, "measuredTime": ""}])
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertEqual(client.get("/api/all").json()["vitals"][0].get("measuredTime") or "", "")
        pulse = self.pulse_observations(client)
        self.assertEqual(pulse["v1"]["observedAt"], "2000-01-02")
        self.assertEqual(pulse["v1"]["timePrecision"], "day")

        self.assertEqual(self.save_vitals(client, [{**base, "measuredTime": "09:15"}]).status_code, 200)
        self.assertEqual(self.save_vitals(client, []).status_code, 200)
        self.assertEqual(client.get("/api/all").json()["vitals"], [])
        with closing(sqlite3.connect(self.database)) as db:
            prefix = health_schema.VITAL_TIME_PREFIX
            self.assertEqual(db.execute("SELECT COUNT(*) FROM meta WHERE substr(k,1,?)=?",
                                        (len(prefix), prefix)).fetchone()[0], 0)

    def test_cross_member_isolation(self):
        client = self.start()
        self.assertEqual(self.save_vitals(client, [
            {"id": "shared-id", "date": "2000-01-02", "pulse": 60, "measuredTime": "08:30"},
        ]).status_code, 200)
        member = client.post("/api/profiles", json={"name": "Synthetic other"}).json()["id"]
        headers = {"X-Health-Profile": member}
        self.assertEqual(client.get("/api/all", headers=headers).json()["vitals"], [])
        self.assertEqual(client.get("/api/observations", headers=headers).json(), {"observations": []})
        saved = self.save_vitals(client, [
            {"id": "shared-id", "date": "2000-01-02", "pulse": 70, "measuredTime": "21:45"},
        ], headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(client.get("/api/all").json()["vitals"][0]["measuredTime"], "08:30")
        self.assertEqual(client.get("/api/all", headers=headers).json()["vitals"][0]["measuredTime"], "21:45")
        self.assertEqual(self.pulse_observations(client)["shared-id"]["observedAt"], "2000-01-02T08:30")
        self.assertEqual(self.pulse_observations(client, headers)["shared-id"]["observedAt"], "2000-01-02T21:45")
        self.assertEqual(self.save_vitals(client, [
            {"id": "shared-id", "date": "2000-01-02", "pulse": 70, "measuredTime": ""},
        ], headers).status_code, 200)
        self.assertEqual(client.get("/api/all").json()["vitals"][0]["measuredTime"], "08:30")

    def test_json_and_standard_roundtrip_preserve_measured_time(self):
        client = self.start()
        self.assertEqual(self.save_vitals(client, [
            {"id": "v1", "date": "2000-01-02", "pulse": 60, "measuredTime": "08:30"},
            {"id": "v2", "date": "2000-01-02", "pulse": 61},
        ]).status_code, 200)
        exported = client.get("/api/export").json()
        self.assertEqual({row["id"]: row["measuredTime"] for row in exported["vitals"]},
                         {"v1": "08:30", "v2": ""})
        json_member = client.post("/api/profiles", json={"name": "Synthetic JSON"}).json()["id"]
        json_headers = {"X-Health-Profile": json_member}
        response = client.post("/api/import", json=exported, headers={
            **json_headers, "X-Health-Version": self.version(client, json_headers),
        })
        self.assertEqual(response.status_code, 200, response.text)
        rows = {row["id"]: row for row in client.get("/api/all", headers=json_headers).json()["vitals"]}
        self.assertEqual(rows["v1"]["measuredTime"], "08:30")
        self.assertEqual(rows["v2"].get("measuredTime") or "", "")
        pulse = self.pulse_observations(client, json_headers)
        self.assertEqual((pulse["v1"]["observedAt"], pulse["v1"]["timePrecision"]),
                         ("2000-01-02T08:30", "minute"))
        self.assertEqual((pulse["v2"]["observedAt"], pulse["v2"]["timePrecision"]),
                         ("2000-01-02", "day"))

        for kind in ("csv", "sqlite"):
            with self.subTest(kind=kind):
                archive = client.get("/api/export/standard", params={"format": kind})
                self.assertEqual(archive.status_code, 200)
                target = f"standard-{kind}"
                upload = {
                    "format": kind, "fileBase64": base64.b64encode(archive.content).decode(),
                    "mappings": [{"sourceCode": "default", "targetCode": target,
                                  "targetName": "Synthetic target"}],
                }
                imported = client.post("/api/import/standard", json=upload)
                self.assertEqual(imported.status_code, 200, imported.text)
                headers = {"X-Health-Profile": target}
                rows = {row["id"]: row for row in client.get("/api/all", headers=headers).json()["vitals"]}
                self.assertEqual(rows["v1"]["measuredTime"], "08:30")
                self.assertEqual(rows["v2"].get("measuredTime") or "", "")
                pulse = self.pulse_observations(client, headers)
                self.assertEqual((pulse["v1"]["observedAt"], pulse["v1"]["timePrecision"]),
                                 ("2000-01-02T08:30", "minute"))
                self.assertEqual((pulse["v2"]["observedAt"], pulse["v2"]["timePrecision"]),
                                 ("2000-01-02", "day"))

    def test_invalid_import_rejected_and_old_v3_without_time_not_fabricated(self):
        client = self.start()
        member = client.post("/api/profiles", json={"name": "Synthetic import"}).json()["id"]
        headers = {"X-Health-Profile": member}
        rejected = client.post("/api/import", json={"vitals": [
            {"id": "v1", "date": "2000-01-02", "pulse": 60, "measuredTime": "25:00"},
        ]}, headers={**headers, "X-Health-Version": self.version(client, headers)})
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual(client.get("/api/all", headers=headers).json()["vitals"], [])

        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT INTO vitals (id,date,pulse,created_at) VALUES ('legacy','2000-01-02',60,1)")
        rows = {row["id"]: row for row in client.get("/api/all").json()["vitals"]}
        self.assertEqual(rows["legacy"].get("measuredTime") or "", "")
        pulse = self.pulse_observations(client)
        self.assertEqual((pulse["legacy"]["observedAt"], pulse["legacy"]["timePrecision"]),
                         ("2000-01-02", "day"))


if __name__ == "__main__":
    unittest.main()

"""Task 037 storage tests, using a new temporary workspace per test."""

import base64
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "Tools"))
import schema_upgrade as schema
import health_repository as server
from health_workspace import workspace_for_db


DAY = "2026-01-01"


def lab(id_, value, **fields):
    return dict(id=id_, date=DAY, category="synthetic", name="Synthetic result",
                value=value, unit="u", **fields)


def report(id_, **fields):
    return dict(id=id_, date=DAY, title="Synthetic report", **fields)


class HealthSchemaTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="health-model-")
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "archive.db"
        workspace = workspace_for_db(self.path)
        binding = patch.multiple(server, _workspace=workspace)
        binding.start()
        self.addCleanup(binding.stop)

    def open_legacy(self):
        connection = sqlite3.connect(self.path)
        self.addCleanup(connection.close)
        connection.execute("BEGIN")
        schema.ensure_legacy(connection)
        connection.commit()
        return connection

    def test_explicit_upgrade_idempotence_and_rollback(self):
        c = self.open_legacy()
        with c:
            c.executemany("INSERT INTO reports(id,date,title) VALUES (?,?,?)",
                          [(x, DAY, "Synthetic report") for x in ("r1", "r2")])
            c.executemany("""INSERT INTO labs (id,date,category,name,value,unit,qualitative,report_id)
                              VALUES (?,?,'test','same name',?,?,?,?)""",
                          [("l1", DAY, 0, "u", "", "r1"), ("l2", DAY, 0, "u", "negative", "r2"),
                           ("l3", DAY, 4, "u", "", "absent")])
            c.execute("INSERT INTO visit(id,date,report_id,revision) VALUES ('v',?,'r2',7)", (DAY,))
            c.execute("INSERT INTO visit_reports VALUES ('v','r1',1)")
            c.execute("INSERT INTO visit_reports VALUES ('v','missing',2)")
        with self.assertRaisesRegex(ValueError, "health_upgrade"):
            server.init_db()
        self.assertFalse(schema.is_current(c))
        self.assertEqual(len(schema.list_observations(c)), 3)
        self.assertEqual(c.execute("SELECT v FROM schema_version").fetchone(), (2,))
        c.execute("BEGIN")
        schema.upgrade(c)
        self.assertEqual(schema.validate(c), [])
        self.assertEqual(c.execute("SELECT report_id,revision FROM visit").fetchone(), ("r1", 7))
        self.assertEqual(c.execute("SELECT report_id FROM visit_reports").fetchall(), [("r1",)])
        self.assertEqual(c.execute("SELECT report_id FROM labs WHERE id='l3'").fetchone(), ("",))
        c.rollback()
        self.assertFalse(schema.is_current(c))
        self.assertEqual(c.execute("SELECT report_id FROM visit").fetchone(), ("r2",))
        self.assertIsNone(c.execute("SELECT name FROM sqlite_master WHERE name='health_observation'").fetchone())
        c.execute("BEGIN")
        schema.upgrade(c)
        first = schema.list_observations(c)
        audit = c.execute("SELECT count(*) FROM health_change").fetchone()
        schema.upgrade(c)
        self.assertEqual(schema.list_observations(c), first)
        self.assertEqual(c.execute("SELECT count(*) FROM health_change").fetchone(), audit)
        c.commit()
        self.assertEqual(schema.validate(c), [])
        self.assertEqual([(r["value"],r["qualitative"]) for r in first], [(0.0, ""), (None, "negative"), (4.0, "")])
        self.assertTrue(all(r["sourceId"] == "unknown" and r["timePrecision"] == "day" for r in first))
        self.assertEqual(server.get_all()["labs"][2]["legacyReportId"], "absent")
        server.replace_labs(server.get_all()["labs"])
        self.assertEqual(c.execute("SELECT count(*) FROM health_change").fetchone(), audit)

    def test_same_day_results_and_unknown_extensions_round_trip(self):
        server.init_db()
        server.replace_reports([report("r1"), report("r2")])
        entries = [
            lab("left", 0, reportId="r1", qualitative="detected", comparator="<=",
                observedAt=DAY + "T09:30", context={"specimen": "synthetic"},
                metricId="synthetic:defined", sourceId="synthetic:source", batchId="synthetic:batch",
                low=0, high=3, rawValue="0.00", extension={"sourcePage": 2}),
            lab("repeat", 0, reportId="r1", observedAt=DAY + "T09:35:17"),
            lab("other-report", 0, reportId="r2"),
            lab("qualitative", None, qualitative="negative"),
            lab("missing", None),
        ]
        server.replace_labs(entries)
        with closing(server.connect()) as c:
            observations = {r["originId"]: r for r in schema.list_observations(c)}
            self.assertEqual(len(observations), 5)
            self.assertEqual(observations["left"]["rawValue"], "0.00")
            self.assertEqual(observations["left"]["referenceLow"], 0)
            self.assertEqual(observations["left"]["timePrecision"], "minute")
            self.assertEqual(observations["repeat"]["timePrecision"], "second")
            self.assertEqual(observations["left"]["value"], 0)
            self.assertIsNone(observations["qualitative"]["value"])
            self.assertEqual(observations["missing"]["qualitative"], "")
            self.assertEqual(c.execute("SELECT source_id FROM health_import_batch").fetchone()[0],
                             "synthetic:source")
            self.assertEqual(schema.validate(c), [])
        # An old client sends only fields it understands.
        old = [{key: value for key, value in entry.items()
                if key in ("id", "date", "category", "name", "value", "unit", "qualitative", "reportId", "low", "high")}
               for entry in entries]
        server.replace_labs(old)
        rows = {row["id"]: row for row in server.get_all()["labs"]}
        self.assertEqual(rows["left"]["comparator"], "<=")
        self.assertEqual(rows["left"]["rawValue"], "0.00")
        self.assertEqual(rows["left"]["extension"], {"sourcePage": 2})
        self.assertEqual(rows["left"]["context"], {"specimen": "synthetic"})

    def test_daily_index_tracks_api_and_direct_sql(self):
        server.init_db()
        server.replace_state([{"id": "w", "date": DAY, "kg": 70, "waist": 80}], {},
                             [{"id": "b", "date": DAY, "waist": 80}])
        server.replace_vitals([{"id": "v", "date": DAY, "glucose": 0, "glucoseTag": "synthetic tag"}])
        server.replace_sleep_logs([{"id": "s", "date": DAY, "hours": 7, "minutes": 420, "source": "synthetic device"}])
        server.replace_diet_days([{"id": "d", "date": DAY, "morningWeight": 70, "waist": 80,
                                   "kcalLow": 100, "kcalHigh": 120, "nutrition": '{"estimate": 110}'}])
        server.replace_diet_weeks([{"id": "week", "weekStart": DAY, "weightAvg": 71}])
        with closing(server.connect()) as c, c:
            rows = schema.list_observations(c)
            self.assertEqual(len([r for r in rows if r["metricId"] == "body.waist"]), 3)
            self.assertEqual(len([r for r in rows if r["metricId"] == "body.weight"]), 2)
            self.assertEqual(len([r for r in rows if r["metricId"] == "sleep.duration"]), 1)
            self.assertEqual(next(r for r in rows if r["metricId"] == "vitals.glucose")["context"],
                             {"glucoseTag": "synthetic tag"})
            self.assertEqual(c.execute("SELECT count(*) FROM health_legacy_analysis").fetchone()[0], 2)
            c.execute("INSERT INTO health_observation_context (observation_id,diet_id) VALUES ('weights:kg:w','d')")
            c.execute("INSERT INTO health_analysis VALUES ('a','trend','mean','1',?,'{}',0)", (DAY,))
            c.execute("INSERT INTO health_analysis_evidence VALUES ('a','weights:kg:w')")
            c.execute("UPDATE weights SET kg=71,waist=NULL WHERE id='w'")
            rows = {r["id"]: r for r in schema.list_observations(c)}
            self.assertEqual(rows["weights:kg:w"]["value"], 71)
            self.assertNotIn("weights:waist:w", rows)
            self.assertEqual(c.execute("SELECT stale FROM health_analysis").fetchone()[0], 1)
            c.execute("DELETE FROM weights WHERE id='w'")
            self.assertEqual(c.execute("SELECT count(*) FROM health_observation_context").fetchone()[0], 0)
            self.assertEqual(schema.validate(c), [])

    def test_differential_visits_and_deletion_policy(self):
        server.init_db()
        server.replace_reports([report("r1"), report("r2")])
        server.replace_labs([lab("l", 4, reportId="r1")])
        server.replace_history({"visits": [{"id": "v", "date": DAY, "reportIds": ["r1", "r2"], "revision": 8}],
                                "medications": [{"id": "m", "name": "synthetic", "visitId": "v"}]})
        server.replace_todo_items([{"id": "f", "text": "synthetic", "visitId": "v"}])
        with closing(server.connect()) as c:
            audit = c.execute("SELECT count(*) FROM health_change").fetchone()[0]
            snapshot = server.get_all()
            server.replace_history({"visits": snapshot["visits"]})
            server.replace_reports(snapshot["reports"])
            self.assertEqual(c.execute("SELECT count(*) FROM health_change").fetchone()[0], audit)
            server.replace_history({"visits": [{**snapshot["visits"][0], "chief": "synthetic edit", "revision": 0}]})
            self.assertEqual(server.get_all()["visits"][0]["revision"], 9)
            server.replace_reports([report("r2")])
            snapshot = server.get_all()
            self.assertEqual(snapshot["visits"][0]["reportIds"], ["r2"])
            self.assertEqual(snapshot["visits"][0]["revision"], 10)
            self.assertEqual(snapshot["labs"][0]["reportId"], "")
            server.replace_history({"visits": []})
            snapshot = server.get_all()
            self.assertEqual(snapshot["medications"][0]["visitId"], "")
            self.assertEqual(snapshot["todoItems"][0]["visitId"], "")
            self.assertEqual(schema.validate(c), [])

    def test_atomic_composition_and_portable_attachments(self):
        server.init_db()
        image = "data:image/png;base64," + base64.b64encode(b"synthetic original").decode()
        with self.assertRaises(ValueError):
            with server.write_transaction() as c:
                server.replace_reports([report("r", file=image)])
                self.assertEqual(len(server.get_all(connection=c)["reports"]), 1)
                server.replace_labs([lab("wrong", 0, comparator="?")])
        self.assertEqual(list(server.image_dir().iterdir()), [])
        self.assertEqual(server.get_all()["reports"], [])
        server.replace_reports([report("r", file=image)])
        server.replace_diet_days([{"id": "d", "date": DAY, "photo": {"lunch": image}}])
        source = server.get_all()["reports"][0]["file"]
        with closing(server.connect()) as c:
            self.assertEqual(c.execute("SELECT count(*) FROM health_attachment").fetchone()[0], 2)
        backup = server.export_payload()
        self.assertEqual(backup["reports"][0]["file"], image)
        self.assertEqual(json.loads(backup["dietDays"][0]["photo"])["lunch"], image)
        server.replace_reports([])
        self.assertIsNotNone(server.attachment_path(source.rsplit("/", 1)[-1]))


if __name__ == "__main__":
    unittest.main()

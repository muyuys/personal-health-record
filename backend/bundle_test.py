# -*- coding: utf-8 -*-
"""验证报告+检验+就诊关联单一事务写入、失败回滚与回退点恢复。"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "server") not in sys.path:
    sys.path.insert(0, str(ROOT / "server"))

from unittest.mock import patch

from fastapi import HTTPException
import health_repository as hs
from backend.app.db import connect, snapshot_version
from backend.app.deps import profile_context
from backend.app.main import _load_storage
from backend.app.routers import recovery, snapshot


def _fake_request(workspace, version: str = ""):
    headers = {"X-Health-Version": version} if version else {}
    return SimpleNamespace(
        headers=headers,
        method="PUT",
        url=SimpleNamespace(path="/api/reports/bundle"),
        app=SimpleNamespace(state=SimpleNamespace(workspace=workspace, deployed=False)),
    )


class BundleTransactionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="health-bundle-")
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "health.db"
        env = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.db_path)})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("HEALTH_CONFIG", None)
        workspace = _load_storage(False)
        hs.check_workspace(workspace)
        hs.configure_workspace(workspace)
        hs.init_db()
        self.workspace = workspace
        with profile_context("default"):
            with hs.write_transaction() as c:
                c.execute(
                    """INSERT INTO visit (id,date,visit_type,department,hospital,doctor,
                       chief,diagnosis,summary,report_id,note,created_at,revision)
                       VALUES ('vis-1','2026-12-20','门诊','内科','协和','','复查','','','', '',1000,0)"""
                )

    def tearDown(self):
        pass

    def _cur_version(self) -> str:
        with profile_context("default"), connect() as c:
            c.execute("BEGIN")
            return snapshot_version(c, hs.get_all(connection=c))

    def test_atomic_bundle_write_and_undo(self):
        ver0 = self._cur_version()
        req = _fake_request(self.workspace, ver0)
        res = snapshot.put_reports_bundle(
            req,
            payload={
                "reports": [{"id": "rep-1", "date": "2026-12-20", "title": "血常规", "hospital": "协和", "file": ""}],
                "labs": [{
                    "id": "lab-1", "date": "2026-12-20", "category": "血常规",
                    "name": "白细胞", "value": 6.5, "unit": "10^9/L", "reportId": "rep-1",
                }],
                "visitLink": {"visitId": "vis-1", "reportIds": ["rep-1"]},
            },
            pid="default",
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["reports"], 1)
        self.assertEqual(res["labs"], 1)
        self.assertEqual(res["visitLinked"], "vis-1")
        self.assertTrue(res.get("recoveryId"))
        self.assertNotEqual(res["snapshotVersion"], ver0)

        with profile_context("default"):
            snap = hs.get_all()
            self.assertEqual(len(snap["reports"]), 1)
            self.assertEqual(len(snap["labs"]), 1)
            self.assertEqual(snap["visits"][0]["reportIds"], ["rep-1"])

        # 利用返回的 recoveryId 一键撤销本次导入
        restore_req = _fake_request(self.workspace, res["snapshotVersion"])
        restore_res = recovery.restore_recovery(
            restore_req,
            payload={"id": res["recoveryId"], "confirm": True},
            pid="default",
        )
        self.assertTrue(restore_res["ok"])
        with profile_context("default"):
            snap_after = hs.get_all()
            self.assertEqual(len(snap_after["reports"]), 0)
            self.assertEqual(len(snap_after["labs"]), 0)

    def test_atomic_bundle_rollback_on_invalid_visit_link(self):
        ver0 = self._cur_version()
        req = _fake_request(self.workspace, ver0)
        with self.assertRaises(HTTPException) as ctx:
            snapshot.put_reports_bundle(
                req,
                payload={
                    "reports": [{"id": "rep-2", "date": "2026-12-21", "title": "肝功", "hospital": "协和", "file": ""}],
                    "labs": [{
                        "id": "lab-2", "date": "2026-12-21", "category": "肝功能",
                        "name": "ALT", "value": 28, "unit": "U/L", "reportId": "rep-2",
                    }],
                    "visitLink": {"visitId": "vis-nonexistent", "reportIds": ["rep-2"]},
                },
                pid="default",
            )
        self.assertEqual(ctx.exception.status_code, 400)
        # 事务回滚：报告和检验均未写入，版本不变
        self.assertEqual(self._cur_version(), ver0)
        with profile_context("default"):
            snap = hs.get_all()
            self.assertEqual(len(snap["reports"]), 0)
            self.assertEqual(len(snap["labs"]), 0)


if __name__ == "__main__":
    unittest.main()

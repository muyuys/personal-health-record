# -*- coding: utf-8 -*-
"""独立验收 P0/P1/P2 问题专项回归测试（全合成数据，无真实个人信息）。"""
from __future__ import annotations

import base64
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "server") not in sys.path:
    sys.path.insert(0, str(ROOT / "server"))

import health_repository as hs
import health_services as hf
from backend.app.db import connect, snapshot_version
from backend.app.deps import profile_context
from backend.app.main import _load_storage, create_app
from backend.app import standard_io as sio
from backend.app.routers import snapshot


def _make_synthetic_pdf(size_bytes: int = 450 * 1024) -> str:
    body = b"%PDF-1.4\n%" + (b"A" * size_bytes) + b"\n%%EOF"
    return "data:application/pdf;base64," + base64.b64encode(body).decode("ascii")


def _fake_request(workspace, version: str = "", path: str = "/api/reports/bundle", method: str = "PUT"):
    headers = {"X-Health-Version": version} if version else {}
    return SimpleNamespace(
        headers=headers,
        method=method,
        url=SimpleNamespace(path=path),
        app=SimpleNamespace(state=SimpleNamespace(workspace=workspace, deployed=False)),
    )


class AuditRemediationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="health-audit-")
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
        hf.install(local=True)
        self.workspace = workspace

    def _cur_version(self) -> str:
        with profile_context("default"), connect() as c:
            c.execute("BEGIN")
            return snapshot_version(c, hs.get_all(connection=c))

    def test_p0_p1_inbox_large_pdf_offload_and_standard_export_strips_attachments(self):
        pdf_data_url = _make_synthetic_pdf(450 * 1024)
        ver0 = self._cur_version()
        req = _fake_request(self.workspace, ver0, "/api/organizer", "PUT")
        res = snapshot.put_organizer(
            req,
            patch={
                "inbox": [{
                    "id": "inb-big",
                    "fileName": "2026-12-20_大体积体检.pdf",
                    "fileData": pdf_data_url,
                    "fingerprint": "fp-big",
                    "status": "unarchived",
                    "createdAt": 1000,
                }]
            },
            pid="default",
        )
        self.assertTrue(res["ok"])
        stored_item = res["organizer"]["inbox"][0]
        # 原件已落盘为 /files/ 路径，不再内联 base64
        self.assertTrue(stored_item["fileData"].startswith("/files/"))

        # 标准 CSV 导出不包含 PDF 原件或 fileData 字段
        csv_zip_bytes = sio.build_csv()
        with zipfile.ZipFile(io.BytesIO(csv_zip_bytes), "r") as z:
            org_csv = z.read("organizer.csv").decode("utf-8")
            self.assertNotIn("fileData", org_csv)
            self.assertNotIn("%PDF-", org_csv)
            self.assertNotIn("data:application/pdf", org_csv)

        # 标准 SQLite 导出不包含 PDF 原件或 fileData 字段
        sql_zip_bytes = sio.build_sqlite(Path(self.tmp.name) / "exports")
        with zipfile.ZipFile(io.BytesIO(sql_zip_bytes), "r") as z:
            db_bytes = z.read("archives/default.db")
            self.assertNotIn(b"%PDF-", db_bytes)
            tmp_db = Path(self.tmp.name) / "check.db"
            tmp_db.write_bytes(db_bytes)
            with sqlite3.connect(tmp_db) as c:
                row = c.execute("SELECT v FROM meta WHERE k='organizer'").fetchone()
                org = json.loads(row[0])
                self.assertNotIn("fileData", org["inbox"][0])

    def test_p1_atomic_inbox_archive_and_scoped_undo_batch(self):
        ver0 = self._cur_version()
        # 1) 单事务归档报告 + 更新 organizer.inbox + 写入检验批次
        res1 = snapshot.put_reports_bundle(
            _fake_request(self.workspace, ver0),
            payload={
                "reports": [{"id": "rep-b1", "date": "2026-12-20", "title": "血常规", "file": ""}],
                "labs": [{
                    "id": "lab-b1", "batchId": "batch-123", "date": "2026-12-20",
                    "category": "血常规", "name": "白细胞", "value": 6.2, "unit": "10^9/L", "reportId": "rep-b1",
                }],
                "organizerPatch": {"inbox": [{"id": "inb-1", "fileName": "a.jpg", "status": "archived"}]},
            },
            pid="default",
        )
        self.assertTrue(res1["ok"])

        # 2) 导入后用户又新增了一条体征记录（不相关数据）
        res2 = snapshot.put_vitals(
            _fake_request(self.workspace, res1["snapshotVersion"], "/api/vitals", "PUT"),
            rows=[{"id": "vit-after", "date": "2026-12-29", "systolic": 120, "diastolic": 80}],
            pid="default",
        )
        self.assertTrue(res2["ok"])

        # 3) 精准撤销导入批次：只删 batch-123 与 rep-b1，保留 vit-after 与 inbox
        res3 = snapshot.undo_import_batch(
            _fake_request(self.workspace, res2["snapshotVersion"], "/api/reports/undo-batch", "POST"),
            payload={"batchId": "batch-123", "reportIds": ["rep-b1"]},
            pid="default",
        )
        self.assertEqual(res3["removedLabs"], 1)
        self.assertEqual(res3["removedReports"], 1)
        with profile_context("default"):
            snap = hs.get_all()
            self.assertEqual(len(snap["reports"]), 0)
            self.assertEqual(len(snap["labs"]), 0)
            self.assertEqual(len(snap["vitals"]), 1)
            self.assertEqual(snap["vitals"][0]["id"], "vit-after")

    def test_p1_standard_merge_preserves_and_merges_followups_inbox_medmeta(self):
        cur = {
            "organizer": {
                "followUps": [{"id": "fu-1", "title": "本地复查"}],
                "inbox": [{"id": "inb-1", "fileName": "a.pdf"}],
                "medMeta": {"m1": {"spec": "5mg"}},
                "medCheckins": {"m1": ["2026-12-28"]},
            }
        }
        inc = {
            "organizer": {
                "followUps": [{"id": "fu-1", "title": "覆盖尝试"}, {"id": "fu-2", "title": "导入复查"}],
                "inbox": [{"id": "inb-2", "fileName": "b.pdf"}],
                "medMeta": {"m1": {"spec": "10mg"}, "m2": {"spec": "20mg"}},
                "medCheckins": {"m1": ["2026-12-28", "2026-12-29"]},
            }
        }
        merged = sio._merge(cur, inc)
        org = merged["organizer"]
        self.assertEqual([x["id"] for x in org["followUps"]], ["fu-1", "fu-2"])
        self.assertEqual(org["followUps"][0]["title"], "本地复查")
        self.assertEqual([x["id"] for x in org["inbox"]], ["inb-1", "inb-2"])
        self.assertEqual(org["medMeta"]["m1"]["spec"], "5mg")
        self.assertEqual(org["medMeta"]["m2"]["spec"], "20mg")
        self.assertEqual(org["medCheckins"]["m1"], ["2026-12-28", "2026-12-29"])

    def test_p0_undo_batch_restores_overwritten_lab_and_deletes_only_added_lab(self):
        # 复现场景：导入前 检验A=1，导入覆盖 检验A=2 并新增 检验B=1；撤销后预期 检验A恢复为1、检验B被删除
        ver0 = self._cur_version()
        orig_a = {
            "id": "lab-A", "batchId": "", "date": "2026-12-20",
            "category": "血常规", "name": "检验A", "value": 1, "unit": "mmol/L", "reportId": "rep-1",
        }
        res0 = snapshot.put_reports_bundle(
            _fake_request(self.workspace, ver0),
            payload={
                "reports": [{"id": "rep-1", "date": "2026-12-20", "title": "复查", "file": ""}],
                "labs": [orig_a],
            },
            pid="default",
        )
        # 导入并覆盖 检验A=2，同时新增 检验B=1（两者均带本次 batch-2）
        updated_a = {**orig_a, "value": 2, "batchId": "batch-2"}
        added_b = {
            "id": "lab-B", "batchId": "batch-2", "date": "2026-12-20",
            "category": "血常规", "name": "检验B", "value": 1, "unit": "mmol/L", "reportId": "rep-1",
        }
        res1 = snapshot.put_reports_bundle(
            _fake_request(self.workspace, res0["snapshotVersion"]),
            payload={"labs": [updated_a, added_b]},
            pid="default",
        )
        # 精准撤销：新增 lab-B 删除，覆盖的 lab-A 恢复原值 1
        res2 = snapshot.undo_import_batch(
            _fake_request(self.workspace, res1["snapshotVersion"], "/api/reports/undo-batch", "POST"),
            payload={
                "batchId": "batch-2",
                "addedLabIds": ["lab-B"],
                "restoreLabs": [orig_a],
                "reportIds": [],
            },
            pid="default",
        )
        self.assertEqual(res2["removedLabs"], 1)
        self.assertEqual(res2["restoredLabs"], 1)
        with profile_context("default"):
            labs = hs.get_all()["labs"]
            self.assertEqual(len(labs), 1)
            self.assertEqual(labs[0]["id"], "lab-A")
            self.assertEqual(labs[0]["value"], 1)

    def test_p2_manifest_route_registered(self):
        app = create_app()
        paths = [r.path for r in app.routes]
        self.assertIn("/manifest.webmanifest", paths)

    def test_p0_json_export_includes_inbox_pdf_and_restores_in_fresh_db(self):
        """P0: JSON 备份包含资料箱原件，在全新数据库恢复后附件可正常打开。"""
        pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n" + (b"B" * 2048) + b"\n%%EOF\n"
        pdf_data_url = "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
        with profile_context("default"):
            hs.replace_organizer({
                "inbox": [
                    {"id": "ib-json-1", "filename": "checkup.pdf", "status": "unarchived", "fileData": pdf_data_url}
                ]
            })
            exported = hs.export_payload()
        inbox_items = (exported.get("organizer") or {}).get("inbox") or []
        self.assertEqual(len(inbox_items), 1)
        self.assertTrue(
            str(inbox_items[0].get("fileData") or "").startswith("data:application/pdf;base64,"),
            "JSON 导出应将资料箱 /files/ PDF 编码为可移植 dataURL",
        )
        # 在全新工作区恢复 JSON 备份
        fresh_dir = tempfile.TemporaryDirectory(prefix="health-fresh-json-")
        try:
            with patch.dict(os.environ, {"HEALTH_DB_PATH": str(Path(fresh_dir.name) / "health.db")}):
                fresh_ws = _load_storage(False)
                hs.check_workspace(fresh_ws)
                hs.configure_workspace(fresh_ws)
                hs.init_db()
                hf.install(local=True)
                with profile_context("default"):
                    sio.replace_snapshot(exported)
                    restored_snap = hs.get_all()
                    restored_inbox = (restored_snap.get("organizer") or {}).get("inbox") or []
                    self.assertEqual(len(restored_inbox), 1)
                    file_ref = restored_inbox[0].get("fileData") or ""
                    self.assertTrue(file_ref.startswith("/files/"))
                    fname = hs.FILE_URL.fullmatch(file_ref).group(1)
                    fpath = hs.attachment_path(fname)
                    self.assertIsNotNone(fpath, "新库恢复后应能解析资料箱 PDF 原件")
                    self.assertEqual(fpath.read_bytes(), pdf_bytes)
        finally:
            hs.configure_workspace(self.workspace)
            fresh_dir.cleanup()

    def test_p1_recovery_checks_inbox_attachments(self):
        """P1: 写前回退点附件校验应覆盖资料箱附件。"""
        from app.routers import recovery as rec_router
        with profile_context("default"):
            snap = {
                "reports": [],
                "dietDays": [],
                "organizer": {
                    "inbox": [
                        {"id": "ib-miss", "filename": "gone.pdf", "fileData": "/files/does-not-exist-999.pdf"}
                    ]
                },
            }
            missing = rec_router._missing_attachments("default", snap)
            self.assertEqual(missing, 1)


if __name__ == "__main__":
    unittest.main()

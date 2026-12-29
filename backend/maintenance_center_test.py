# -*- coding: utf-8 -*-
"""Phase 6 数据维护中心专项测试：完整性与版本状态、磁盘统计、失效附件识别、未引用孤儿文件安全清理。"""
from __future__ import annotations

import base64
import os
import sys
import tempfile
import unittest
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
from backend.app.deps import profile_context
from backend.app.main import _load_storage
from backend.app.routers import maintenance


def _req(workspace):
    return SimpleNamespace(
        headers={},
        method="GET",
        url=SimpleNamespace(path="/api/maintenance/summary"),
        app=SimpleNamespace(state=SimpleNamespace(workspace=workspace, deployed=False)),
    )


class MaintenanceCenterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="health-maint-")
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "health.db"
        env = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.db_path)})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("HEALTH_CONFIG", None)
        ws = _load_storage(False)
        hs.check_workspace(ws)
        hs.configure_workspace(ws)
        hs.init_db()
        hf.install(local=True)
        self.workspace = ws

    def test_summary_and_safe_orphan_cleanup(self):
        pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"
        pdf_url = "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
        with profile_context("default"):
            # 1 个正常引用的资料箱 PDF + 1 个失效引用的报告附件
            hs.replace_organizer({
                "inbox": [{"id": "ib-ok", "filename": "ok.pdf", "fileData": pdf_url}]
            })
            hs.replace_reports([
                {"id": "rep-broken", "date": "2026-12-01", "title": "缺失原件报告", "file": "/files/missing-999.pdf"}
            ])
            snap = hs.get_all()
            kept_ref = snap["organizer"]["inbox"][0]["fileData"]
            kept_name = hs.FILE_URL.fullmatch(kept_ref).group(1)

            # 写入一个未被任何记录引用的孤儿文件
            orphan_path = hs.image_dir() / "orphan-unused.pdf"
            orphan_path.write_bytes(b"unused-data-12345")

        summary = maintenance.maintenance_summary(_req(self.workspace), pid="default")
        self.assertTrue(summary["runtime"]["integrityOk"])
        self.assertGreater(summary["storage"]["dbBytes"], 0)
        self.assertIn("missing-999.pdf", summary["health"]["brokenAttachments"])
        orphan_names = [f["filename"] for f in summary["health"]["orphanFiles"]]
        self.assertIn("orphan-unused.pdf", orphan_names)
        self.assertNotIn(kept_name, orphan_names)

        # 尝试同时清理孤儿文件与被引用的资料箱文件：只应删除孤儿文件，绝不误删被引用文件
        res = maintenance.clean_orphan_files(
            _req(self.workspace),
            {"filenames": ["orphan-unused.pdf", kept_name]},
            pid="default",
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["removed"], ["orphan-unused.pdf"])
        self.assertEqual(res["skippedReferenced"], [kept_name])
        self.assertGreater(res["freedBytes"], 0)
        with profile_context("default"):
            self.assertIsNotNone(hs.attachment_path(kept_name))
            self.assertFalse((hs.image_dir() / "orphan-unused.pdf").exists())


if __name__ == "__main__":
    unittest.main()

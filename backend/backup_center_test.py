# -*- coding: utf-8 -*-
"""Phase 2 备份中心专项测试：全量备份、加密备份、完整性校验、篡改/错密拦截、恢复前差异预览与跨工作区迁移恢复。"""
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
from backend.app.routers import backup


def _req(workspace):
    return SimpleNamespace(
        headers={},
        method="POST",
        url=SimpleNamespace(path="/api/backup"),
        app=SimpleNamespace(state=SimpleNamespace(workspace=workspace, deployed=False)),
    )


class BackupCenterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="health-backup-src-")
        self.addCleanup(self.tmp.cleanup)
        self.ext_dir = tempfile.TemporaryDirectory(prefix="health-backup-ext-")
        self.addCleanup(self.ext_dir.cleanup)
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

    def test_full_backup_encrypted_verify_diff_and_migrate(self):
        pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n" + (b"X" * 1024) + b"\n%%EOF\n"
        pdf_url = "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
        with profile_context("default"):
            hs.replace_labs([{"id": "lab-1", "date": "2026-12-01", "category": "生化", "name": "空腹血糖", "value": 5.3, "unit": "mmol/L"}])
            hs.replace_organizer({
                "inbox": [{"id": "ib-1", "filename": "annual.pdf", "status": "unarchived", "fileData": pdf_url}]
            })

        # 1. 配置自定义异盘目录
        res_cfg = backup.update_backup_settings(
            _req(self.workspace),
            {"autoEnabled": True, "retentionDays": 14, "maxBackups": 10, "targetDir": self.ext_dir.name},
        )
        self.assertTrue(res_cfg["ok"])
        self.assertEqual(Path(res_cfg["effectiveDir"]), Path(self.ext_dir.name).resolve())

        # 2. 创建加密全量备份
        created = backup.create_backup(_req(self.workspace), {"password": "test-pass-123", "note": "年度迁移备份"})
        self.assertTrue(created["encrypted"])
        self.assertTrue(created["filename"].endswith(".hbak"))
        bak_path = Path(created["path"])
        self.assertTrue(bak_path.is_file())
        raw_bytes = bak_path.read_bytes()

        # 3. 错误密码校验失败，正确密码校验通过
        bad = backup.verify_backup_bytes(raw_bytes, "wrong-pass")
        self.assertFalse(bad["ok"])
        good = backup.verify_backup_bytes(raw_bytes, "test-pass-123")
        self.assertTrue(good["ok"], good.get("issues"))
        self.assertGreaterEqual(good["checkedFiles"], 2)

        # 4. 篡改字节会被 HMAC 拦截
        tampered = bytearray(raw_bytes)
        tampered[-1] ^= 0xFF
        self.assertFalse(backup.verify_backup_bytes(bytes(tampered), "test-pass-123")["ok"])

        # 5. 在全新工作区预览差异并执行迁移恢复
        dst_tmp = tempfile.TemporaryDirectory(prefix="health-backup-dst-")
        try:
            with patch.dict(os.environ, {"HEALTH_DB_PATH": str(Path(dst_tmp.name) / "health.db")}):
                dst_ws = _load_storage(False)
                hs.check_workspace(dst_ws)
                hs.configure_workspace(dst_ws)
                hs.init_db()
                hf.install(local=True)

                b64 = base64.b64encode(raw_bytes).decode("ascii")
                preview = backup.preview_restore(_req(dst_ws), {"fileBase64": b64, "password": "test-pass-123"})
                self.assertTrue(preview["ok"])
                self.assertEqual(preview["diffs"][0]["changes"]["labs"]["backup"], 1)
                self.assertEqual(preview["diffs"][0]["changes"]["labs"]["current"], 0)
                self.assertEqual(preview["diffs"][0]["changes"]["inbox"]["backup"], 1)

                restored = backup.restore_backup(_req(dst_ws), {"fileBase64": b64, "password": "test-pass-123"})
                self.assertTrue(restored["ok"])
                self.assertIn("default", restored["restoredMembers"])
                self.assertGreaterEqual(restored["restoredFiles"], 1)

                with profile_context("default"):
                    snap = hs.get_all()
                    self.assertEqual(len(snap["labs"]), 1)
                    self.assertEqual(snap["labs"][0]["value"], 5.3)
                    inbox = (snap.get("organizer") or {}).get("inbox") or []
                    self.assertEqual(len(inbox), 1)
                    fname = hs.FILE_URL.fullmatch(inbox[0]["fileData"]).group(1)
                    fpath = hs.attachment_path(fname)
                    self.assertIsNotNone(fpath)
                    self.assertEqual(fpath.read_bytes(), pdf_bytes)
        finally:
            hs.configure_workspace(self.workspace)
            dst_tmp.cleanup()


if __name__ == "__main__":
    unittest.main()

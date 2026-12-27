# -*- coding: utf-8 -*-
"""独立冒烟测试：验证共享初始化和 visit CRUD 的 SQL 逻辑。

用临时数据库副本，绝不触碰真实 data/health.db。
"""
import os
import sqlite3
import sys
import tempfile
import time
import uuid
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app.db as db  # noqa: E402
import app
import health_repository as hs  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from Tools.schema_upgrade import LEGACY_VERSION, ensure_legacy, is_current  # noqa: E402
from health_workspace import load_workspace  # noqa: E402


def main(test_db: Path):
    hs.configure_workspace(load_workspace())

    # 旧库只能由测试夹具 ensure_legacy 生成，且不属于当前结构。
    legacy_db = test_db.with_name("hs.db")
    with closing(sqlite3.connect(legacy_db)) as legacy_connection, legacy_connection:
        legacy_connection.execute("BEGIN")
        ensure_legacy(legacy_connection)
        assert not is_current(legacy_connection)
        assert legacy_connection.execute("SELECT v FROM schema_version").fetchone()[0] == LEGACY_VERSION
    print("[0] legacy fixture OK: ensure_legacy 生成旧库且非当前结构")

    # 1) 初始化当前结构
    hs.init_db()
    with db.connect() as c:
        assert is_current(c), "init_db 应初始化当前结构"
        cols = {r["name"] for r in c.execute("PRAGMA table_info(visit)")}
        assert "revision" in cols, "visit 表缺少 revision 列"
        ver = c.execute("SELECT v FROM schema_version").fetchone()["v"]
        assert ver != LEGACY_VERSION
    print(f"[1] init OK: 当前结构, schema_version={ver}")

    # 幂等：再跑一次不应报错
    hs.init_db()
    print("[2] init 幂等 OK")

    # 2) 模拟 CRUD（复刻 visits.py 的 SQL）
    def now_ms():
        return int(time.time() * 1000)

    c = hs.connect()
    vid = "vis-" + uuid.uuid4().hex[:12]
    c.execute(
        """INSERT INTO visit (id,date,visit_type,department,hospital,doctor,
           chief,diagnosis,summary,report_id,note,created_at,revision)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)""",
        (vid, "2026-11-09", "门诊", "心内科", "新医院", "张医生", "胸闷", "心律不齐", "建议观察", "", "", now_ms()),
    )
    c.commit()
    r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
    assert r["revision"] == 0 and r["department"] == "心内科"
    print("[3] create OK:", vid, "revision=0")

    # 3) 更新：expected_revision=0 匹配 -> revision=1
    cur_rev = int(r["revision"])
    new_rev = cur_rev + 1
    c.execute(
        """UPDATE visit SET date=?,visit_type=?,department=?,hospital=?,doctor=?,
           chief=?,diagnosis=?,summary=?,report_id=?,note=?,revision=?
           WHERE id=? AND revision=?""",
        ("2026-11-09", "门诊", "心内科", "新医院", "张医生", "胸闷加重", "心律不齐", "复查", "", "", new_rev, vid, cur_rev),
    )
    c.commit()
    r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
    assert r["revision"] == 1 and r["chief"] == "胸闷加重"
    print("[4] update OK: revision=1, chief 已改")

    # 4) 冲突：用过期 revision=0 再更新，应影响 0 行
    stale = 0
    c.execute(
        """UPDATE visit SET summary=?, revision=? WHERE id=? AND revision=?""",
        ("不该写入", 99, vid, stale),
    )
    c.commit()
    r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
    assert r["revision"] == 1 and r["summary"] == "复查", "陈旧 revision 不应覆盖"
    print("[5] 冲突保护 OK: 陈旧 revision 写入被拒, revision 仍为1, summary 未变")
    c.close()

    print("\nALL SMOKE TESTS PASSED")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="visit_smoke_") as directory:
        path = Path(directory) / "health.db"
        with patch.dict(os.environ, {"HEALTH_DB_PATH": str(path)}):
            os.environ.pop("HEALTH_CONFIG", None)
            main(path)

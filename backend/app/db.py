# -*- coding: utf-8 -*-
"""在共享服务选定的成员库上执行 FastAPI 的版本化迁移。"""
from __future__ import annotations

import sqlite3
from contextlib import closing, contextmanager
from typing import Iterator

from .legacy import legacy as hs

_db_lock = hs._db_lock
db_path = hs.db_path


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    with closing(hs.connect()) as connection, connection:
        yield connection


# 当前代码期望的 schema 版本；每加一个迁移 +1。
SCHEMA_VERSION = 2


def _current_version(c: sqlite3.Connection) -> int:
    c.execute("CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)")
    row = c.execute("SELECT v FROM schema_version LIMIT 1").fetchone()
    return int(row["v"]) if row else 0


def _set_version(c: sqlite3.Connection, v: int) -> None:
    c.execute("DELETE FROM schema_version")
    c.execute("INSERT INTO schema_version (v) VALUES (?)", (v,))


def migrate() -> None:
    """版本化迁移。幂等：已是最新则不动作。

    迁移 0 -> 1：给 visit 表补 revision 列（乐观并发版本）。
    迁移 1 -> 2：新增 visit_reports 多对多关联表（回填既有 visit.report_id），给 todo_item 补 visit_id 外键列。
    """
    with _db_lock, connect() as c:
        c.execute("PRAGMA journal_mode=WAL")
        cur = _current_version(c)

        if cur < 1:
            cols = {r["name"] for r in c.execute("PRAGMA table_info(visit)").fetchall()}
            # visit 表应已由旧 init_db 建好；若不存在则建最小结构
            if not cols:
                c.execute(
                    """CREATE TABLE IF NOT EXISTS visit (
                       id TEXT PRIMARY KEY, date TEXT NOT NULL, visit_type TEXT DEFAULT '',
                       department TEXT DEFAULT '', hospital TEXT DEFAULT '', doctor TEXT DEFAULT '',
                       chief TEXT DEFAULT '', diagnosis TEXT DEFAULT '', summary TEXT DEFAULT '',
                       report_id TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER)"""
                )
                cols = {"id", "date", "visit_type", "department", "hospital", "doctor",
                        "chief", "diagnosis", "summary", "report_id", "note", "created_at"}
            if "revision" not in cols:
                c.execute("ALTER TABLE visit ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
            _set_version(c, 1)

        if cur < 2:
            c.execute(
                """CREATE TABLE IF NOT EXISTS visit_reports (
                   visit_id TEXT NOT NULL,
                   report_id TEXT NOT NULL,
                   created_at INTEGER NOT NULL DEFAULT 0,
                   PRIMARY KEY (visit_id, report_id)
                )"""
            )
            # 回填既有 visit.report_id（幂等）
            c.execute(
                """INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at)
                   SELECT id, TRIM(report_id), COALESCE(created_at, 0)
                   FROM visit
                   WHERE TRIM(COALESCE(report_id, '')) != ''"""
            )
            todo_cols = {r["name"] for r in c.execute("PRAGMA table_info(todo_item)").fetchall()}
            if todo_cols and "visit_id" not in todo_cols:
                c.execute("ALTER TABLE todo_item ADD COLUMN visit_id TEXT DEFAULT ''")
            _set_version(c, 2)
        c.commit()

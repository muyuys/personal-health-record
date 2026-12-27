# -*- coding: utf-8 -*-
"""成员 SQLite 连接及批量 API 的快照版本。"""
from __future__ import annotations

import json
import sqlite3
from contextlib import closing, contextmanager
from hashlib import sha256
from typing import Iterator
from uuid import uuid4

from .legacy import legacy as hs

_VERSION_KEY = "apiSnapshotVersion"


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    with closing(hs.connect()) as connection, connection:
        yield connection


def snapshot_version(connection: sqlite3.Connection, snapshot: dict) -> str:
    # 摘要同时覆盖绕过 FastAPI 的旧页面和本机工具写入。
    nonce = connection.execute("SELECT v FROM meta WHERE k=?", (_VERSION_KEY,)).fetchone()
    facts = {k: v for k, v in snapshot.items() if k not in ("export", "savedAt")}
    data = [str(hs.db_path()), nonce[0] if nonce else "", facts]
    return sha256(json.dumps(data, sort_keys=True, ensure_ascii=True).encode("ascii")).hexdigest()


def advance_snapshot(connection: sqlite3.Connection) -> None:
    # 成功的无操作 PUT 也取得新版本。失败时和业务数据一起回滚。
    connection.execute(
        "INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)", (_VERSION_KEY, uuid4().hex)
    )

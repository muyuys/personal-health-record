# -*- coding: utf-8 -*-
"""在已授权的工作区内选择成员档案。"""
from __future__ import annotations

import contextlib
from typing import Iterator

from fastapi import HTTPException, Request

from . import db
from .legacy import features as hf, legacy as hs

from health_workspace import valid_profile_id


@contextlib.contextmanager
def profile_context(pid: str) -> Iterator[str]:
    """在路由执行上下文内设定及重置共享成员变量。"""
    if not valid_profile_id(pid):
        raise ValueError("档案码格式无效")
    with hf.scope(pid):
        if pid != "default":
            with hs._db_lock:
                hs.init_db()
                db.migrate()
                hf.init_chat()
        yield pid


def resolve_profile(request: Request) -> str:
    """解析并校验成员，返回 pid（不改变任何全局状态）。"""
    pid = request.headers.get("X-Health-Profile") or request.query_params.get("profile") or "default"
    if not hf.member(pid):
        raise HTTPException(404, "成员不存在")
    return pid

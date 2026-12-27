# -*- coding: utf-8 -*-
"""就诊逐条 CRUD —— 替代旧「PUT /api/history 整表替换」。

关键点（对应 docs §3.2 / §4.3 与 Task 034）：
- 逐条写，不再 DELETE FROM visit 后整批覆盖；
- 写请求带 expected_revision，版本不一致返回 409（不静默覆盖）；
- 每次成功写 revision += 1；
- 支持一次就诊关联多份报告（visit_reports 多对多表 + visit.report_id 兼容主报告 id）；
- 按成员隔离：profile_scope 依赖切换 db 的 _profile_scope 后 connect() 指向成员库。
"""
from __future__ import annotations

import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import connect, _db_lock
from ..models import Visit, VisitCreate, VisitUpdate, WriteResult
from ..deps import profile_context, resolve_profile
from .snapshot import invalidate_snapshot

router = APIRouter(prefix="/api/visits", tags=["visits"])


def _normalize_report_ids(report_ids: list[str] | None, report_id: str | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for rid in (report_ids or []):
        s = str(rid or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    # 兼容仅传单值 reportId 的旧调用方：当 reportIds 为空时吸收 reportId
    if not out and report_id:
        s = str(report_id).strip()
        if s:
            out.append(s)
    return out


def _fetch_visit_report_map(c, visit_ids: list[str] | None = None) -> dict[str, list[str]]:
    res: dict[str, list[str]] = {}
    try:
        if visit_ids is None:
            rows = c.execute(
                "SELECT visit_id, report_id FROM visit_reports ORDER BY created_at, report_id"
            ).fetchall()
        elif not visit_ids:
            return res
        else:
            qs = ",".join("?" for _ in visit_ids)
            rows = c.execute(
                f"SELECT visit_id, report_id FROM visit_reports WHERE visit_id IN ({qs}) ORDER BY created_at, report_id",
                visit_ids,
            ).fetchall()
        for row in rows:
            vid = row["visit_id"]
            rid = str(row["report_id"] or "").strip()
            if rid:
                res.setdefault(vid, []).append(rid)
    except Exception:  # noqa: BLE001
        pass
    return res


def _sync_visit_reports(c, vid: str, report_ids: list[str]) -> None:
    c.execute(
        """CREATE TABLE IF NOT EXISTS visit_reports (
           visit_id TEXT NOT NULL,
           report_id TEXT NOT NULL,
           created_at INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (visit_id, report_id)
        )"""
    )
    c.execute("DELETE FROM visit_reports WHERE visit_id=?", (vid,))
    now = int(time.time() * 1000)
    if report_ids:
        c.executemany(
            "INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at) VALUES (?,?,?)",
            [(vid, rid, now + idx) for idx, rid in enumerate(report_ids)],
        )


def _row_to_visit(r, report_map: dict[str, list[str]] | None = None) -> Visit:
    vid = r["id"]
    legacy_rid = str(r["report_id"] or "").strip()
    rids = list((report_map or {}).get(vid, []))
    if legacy_rid and legacy_rid not in rids:
        rids.insert(0, legacy_rid)
    primary = rids[0] if rids else ""
    return Visit(
        id=vid,
        date=r["date"] or "",
        visitType=r["visit_type"] or "",
        department=r["department"] or "",
        hospital=r["hospital"] or "",
        doctor=r["doctor"] or "",
        chief=r["chief"] or "",
        diagnosis=r["diagnosis"] or "",
        summary=r["summary"] or "",
        note=r["note"] or "",
        reportId=primary,
        reportIds=rids,
        createdAt=int(r["created_at"] or 0),
        revision=int(r["revision"] or 0),
    )


@router.get("", response_model=list[Visit])
def list_visits(pid: str = Depends(resolve_profile)):
    with profile_context(pid), _db_lock, connect() as c:
        rows = c.execute("SELECT * FROM visit ORDER BY date DESC, created_at DESC").fetchall()
        rmap = _fetch_visit_report_map(c)
        return [_row_to_visit(r, rmap) for r in rows]


@router.get("/{vid}", response_model=Visit)
def get_visit(vid: str, pid: str = Depends(resolve_profile)):
    with profile_context(pid), _db_lock, connect() as c:
        r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
        if not r:
            raise HTTPException(404, "就诊记录不存在")
        rmap = _fetch_visit_report_map(c, [vid])
        return _row_to_visit(r, rmap)


@router.post("", response_model=WriteResult, status_code=201)
def create_visit(body: VisitCreate, pid: str = Depends(resolve_profile)):
    vid = "vis-" + uuid.uuid4().hex[:12]
    created = int(time.time() * 1000)
    rids = _normalize_report_ids(body.reportIds, body.reportId)
    primary_rid = rids[0] if rids else ""
    with profile_context(pid), _db_lock, connect() as c:
        c.execute(
            """INSERT INTO visit (id,date,visit_type,department,hospital,doctor,
               chief,diagnosis,summary,report_id,note,created_at,revision)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)""",
            (vid, body.date, body.visitType, body.department, body.hospital, body.doctor,
             body.chief, body.diagnosis, body.summary, primary_rid, body.note, created),
        )
        _sync_visit_reports(c, vid, rids)
        r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
        rmap = _fetch_visit_report_map(c, [vid])
        res = WriteResult(item=_row_to_visit(r, rmap), revision=0)
    invalidate_snapshot(pid)
    return res


@router.put("/{vid}", response_model=WriteResult)
def update_visit(vid: str, body: VisitUpdate, pid: str = Depends(resolve_profile)):
    rids = _normalize_report_ids(body.reportIds, body.reportId)
    primary_rid = rids[0] if rids else ""
    with profile_context(pid), _db_lock, connect() as c:
        r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
        if not r:
            raise HTTPException(404, "就诊记录不存在")
        cur_rev = int(r["revision"] or 0)
        if body.expected_revision != cur_rev:
            rmap = _fetch_visit_report_map(c, [vid])
            _conflict(cur_rev, _row_to_visit(r, rmap).model_dump())

        new_rev = cur_rev + 1
        c.execute(
            """UPDATE visit SET date=?,visit_type=?,department=?,hospital=?,doctor=?,
               chief=?,diagnosis=?,summary=?,report_id=?,note=?,revision=?
               WHERE id=? AND revision=?""",
            (body.date, body.visitType, body.department, body.hospital, body.doctor,
             body.chief, body.diagnosis, body.summary, primary_rid, body.note,
             new_rev, vid, cur_rev),
        )
        _sync_visit_reports(c, vid, rids)
        r2 = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
        rmap2 = _fetch_visit_report_map(c, [vid])
        res = WriteResult(item=_row_to_visit(r2, rmap2), revision=new_rev)
    invalidate_snapshot(pid)
    return res


def _conflict(cur_rev: int, current: dict):
    from fastapi import HTTPException as _H
    raise _H(status_code=409, detail={"message": f"版本冲突：实际 revision={cur_rev}", "current": current})


@router.delete("/{vid}", status_code=204)
def delete_visit(vid: str, expected_revision: int = Query(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid), _db_lock, connect() as c:
        r = c.execute("SELECT revision FROM visit WHERE id=?", (vid,)).fetchone()
        if not r:
            raise HTTPException(404, "就诊记录不存在")
        cur_rev = int(r["revision"] or 0)
        if expected_revision != cur_rev:
            current = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
            rmap = _fetch_visit_report_map(c, [vid])
            _conflict(cur_rev, _row_to_visit(current, rmap).model_dump())
        c.execute("DELETE FROM visit WHERE id=? AND revision=?", (vid, cur_rev))
        try:
            c.execute("DELETE FROM visit_reports WHERE visit_id=?", (vid,))
        except Exception:  # noqa: BLE001
            pass
    invalidate_snapshot(pid)
    return None

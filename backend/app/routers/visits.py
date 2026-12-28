# -*- coding: utf-8 -*-
"""就诊逐条 CRUD —— 替代旧「PUT /api/history 整表替换」。

关键点（对应 docs §3.2 / §4.3 与 Task 034）：
- 逐条写，不再 DELETE FROM visit 后整批覆盖；
- 写请求带 expected_revision，版本不一致返回 409（不静默覆盖）；
- 每次成功写 revision += 1；
- 支持一次就诊关联多份报告（visit_reports 多对多关联，主报告由关联顺序确定）；
- 按成员隔离：profile_scope 依赖切换 db 的 _profile_scope 后 connect() 指向成员库。
"""
from __future__ import annotations

import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from ..db import advance_snapshot, connect
import health_repository as hs
from ..models import Visit, VisitBase, VisitCreate, VisitUpdate, WriteResult
from ..deps import profile_context, resolve_profile
from . import recovery

router = APIRouter(prefix="/api/visits", tags=["visits"])


def _normalize_report_ids(report_ids: list[str] | None, report_id: str | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for rid in report_ids if report_ids is not None else [report_id]:
        s = str(rid or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _fetch_visit_report_map(c, vid: str | None = None) -> dict[str, list[str]]:
    sql = ("SELECT vr.visit_id, vr.report_id FROM visit_reports vr "
           "JOIN reports r ON r.id=vr.report_id")
    args = ()
    if vid is not None:
        sql += " WHERE vr.visit_id=?"
        args = (vid,)
    report_map: dict[str, list[str]] = {}
    for row in c.execute(sql + " ORDER BY vr.created_at, vr.report_id", args):
        report_map.setdefault(row["visit_id"], []).append(row["report_id"])
    return report_map


def _sync_visit_reports(c, vid: str, report_ids: list[str]) -> None:
    c.execute("DELETE FROM visit_reports WHERE visit_id=?", (vid,))
    now = int(time.time() * 1000)
    if report_ids:
        c.executemany(
            "INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at) VALUES (?,?,?)",
            [(vid, rid, now + idx) for idx, rid in enumerate(report_ids)],
        )


def _row_to_visit(r, report_map: dict[str, list[str]] | None = None) -> Visit:
    vid = r["id"]
    rids = list((report_map or {}).get(vid, []))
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
    with profile_context(pid), connect() as c:
        c.execute("BEGIN")
        rows = c.execute("SELECT * FROM visit ORDER BY date DESC, created_at DESC").fetchall()
        rmap = _fetch_visit_report_map(c)
        return [_row_to_visit(r, rmap) for r in rows]


@router.get("/{vid}", response_model=Visit)
def get_visit(vid: str, pid: str = Depends(resolve_profile)):
    with profile_context(pid), connect() as c:
        c.execute("BEGIN")
        r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
        if not r:
            raise HTTPException(404, "就诊记录不存在")
        rmap = _fetch_visit_report_map(c, vid)
        return _row_to_visit(r, rmap)


@router.post("", response_model=WriteResult, status_code=201)
def create_visit(body: VisitCreate, request: Request, pid: str = Depends(resolve_profile)):
    vid = "vis-" + uuid.uuid4().hex[:12]
    created = int(time.time() * 1000)
    rids = _body_report_ids(body)
    primary_rid = rids[0] if rids else ""
    point = None
    try:
        with profile_context(pid), hs.write_transaction() as c:
            _require_reports(c, rids)
            point = recovery.save_before_write(request, pid, c, "visit.create")
            c.execute(
                """INSERT INTO visit (id,date,visit_type,department,hospital,doctor,
                   chief,diagnosis,summary,report_id,note,created_at,revision)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)""",
                (vid, body.date, body.visitType, body.department, body.hospital, body.doctor,
                 body.chief, body.diagnosis, body.summary, primary_rid, body.note, created),
            )
            _sync_visit_reports(c, vid, rids)
            r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
            rmap = _fetch_visit_report_map(c, vid)
            res = WriteResult(item=_row_to_visit(r, rmap), revision=0)
            advance_snapshot(c)
    except BaseException:
        recovery.discard(point)
        raise
    return res


@router.put("/{vid}", response_model=WriteResult)
def update_visit(vid: str, body: VisitUpdate, request: Request, pid: str = Depends(resolve_profile)):
    if body.id != vid:
        raise HTTPException(400, "就诊记录编号不一致")
    rids = _body_report_ids(body)
    primary_rid = rids[0] if rids else ""
    point = None
    try:
        with profile_context(pid), hs.write_transaction() as c:
            r = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
            if not r:
                raise HTTPException(404, "就诊记录不存在")
            cur_rev = int(r["revision"] or 0)
            if body.expected_revision != cur_rev:
                rmap = _fetch_visit_report_map(c, vid)
                _conflict(cur_rev, _row_to_visit(r, rmap).model_dump())

            _require_reports(c, rids)
            point = recovery.save_before_write(request, pid, c, "visit.update")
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
            rmap2 = _fetch_visit_report_map(c, vid)
            res = WriteResult(item=_row_to_visit(r2, rmap2), revision=new_rev)
            advance_snapshot(c)
    except BaseException:
        recovery.discard(point)
        raise
    return res


def _body_report_ids(body: VisitBase) -> list[str]:
    return _normalize_report_ids(body.reportIds if "reportIds" in body.model_fields_set else None, body.reportId)


def _require_reports(c, report_ids: list[str]) -> None:
    if any(c.execute("SELECT 1 FROM reports WHERE id=?", (rid,)).fetchone() is None for rid in report_ids):
        raise HTTPException(400, "关联报告不存在或不属于当前成员")


def _conflict(cur_rev: int, current: dict):
    raise HTTPException(status_code=409, detail={"message": f"版本冲突：实际 revision={cur_rev}", "current": current})


@router.delete("/{vid}", status_code=204)
def delete_visit(vid: str, request: Request, expected_revision: int = Query(...), pid: str = Depends(resolve_profile)):
    point = None
    try:
        with profile_context(pid), hs.write_transaction() as c:
            r = c.execute("SELECT revision FROM visit WHERE id=?", (vid,)).fetchone()
            if not r:
                raise HTTPException(404, "就诊记录不存在")
            cur_rev = int(r["revision"] or 0)
            if expected_revision != cur_rev:
                current = c.execute("SELECT * FROM visit WHERE id=?", (vid,)).fetchone()
                rmap = _fetch_visit_report_map(c, vid)
                _conflict(cur_rev, _row_to_visit(current, rmap).model_dump())
            point = recovery.save_before_write(request, pid, c, "visit.delete")
            c.execute("DELETE FROM visit_reports WHERE visit_id=?", (vid,))
            c.execute("UPDATE medication SET visit_id='' WHERE visit_id=?", (vid,))
            c.execute("UPDATE todo_item SET visit_id='' WHERE visit_id=?", (vid,))
            c.execute("DELETE FROM visit WHERE id=? AND revision=?", (vid, cur_rev))
            advance_snapshot(c)
    except BaseException:
        recovery.discard(point)
        raise
    return None

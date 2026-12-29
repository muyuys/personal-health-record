# -*- coding: utf-8 -*-
"""成员快照、批量写入与导入导出。"""
from __future__ import annotations

import base64 as _base64
import sqlite3
import zipfile
from collections.abc import Callable

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

import health_repository as hs
from .. import lab_std
from .. import standard_io as sio
from ..db import advance_snapshot, connect, snapshot_version
from ..deps import hf, profile_context, resolve_profile
from . import recovery

router = APIRouter(prefix="/api", tags=["snapshot"])


def _override_path(request: Request):
    workspace = request.app.state.workspace
    return workspace.checked_path(workspace.db_path.with_name("lab_map_overrides.json"))


@router.get("/all")
def get_all(request: Request, pid: str = Depends(resolve_profile)):
    with profile_context(pid), connect() as c:
        c.execute("BEGIN")
        snap = hs.get_all(connection=c)
        snap["snapshotVersion"] = snapshot_version(c, snap)
    # 检验指标标准化：为每条 lab 派生 analyteId/valueStd/lowStd/highStd/method/stdStatus
    overrides = lab_std.load_overrides(_override_path(request))
    snap["labs"] = lab_std.enrich_labs(snap.get("labs") or [], overrides)
    return snap


def _write_snapshot(request: Request, pid: str, write: Callable[[], dict], action: str = "") -> dict:
    expected = (request.headers.get("X-Health-Version") or "").strip()
    if not expected:
        raise HTTPException(428, "缺少档案版本，请重新加载后再保存")
    point = None
    try:
        with profile_context(pid), hs.write_transaction() as c:
            # A 的写事务在读取版本前取得 SQLite 写锁，覆盖同一库的其他进程。
            if expected != snapshot_version(c, hs.get_all(connection=c)):
                raise HTTPException(409, "档案已更新，请重新加载后处理未保存的更改")
            point = recovery.save_before_write(
                request, pid, c, action or f"{request.method} {request.url.path}"
            )
            try:
                result = write()
            except (AttributeError, KeyError, OverflowError, TypeError, ValueError, sqlite3.IntegrityError):
                raise HTTPException(400, "档案数据格式或关联无效") from None
            advance_snapshot(c)
            result["snapshotVersion"] = snapshot_version(c, hs.get_all(connection=c))
            if point and point.get("id"):
                result["recoveryId"] = point["id"]
    except BaseException:
        recovery.discard(point)
        raise
    return result


@router.get("/observations")
def observations(pid: str = Depends(resolve_profile)):
    import health_schema

    with profile_context(pid), connect() as c:
        c.execute("BEGIN")
        return {"observations": health_schema.list_observations(c)}


@router.get("/labs/analytes")
def labs_analytes():
    """标准指标字典全量（给前端筛选/维护页用）。"""
    return {"analytes": lab_std.list_analytes()}


@router.get("/labs/unmapped")
def labs_unmapped(request: Request, pid: str = Depends(resolve_profile)):
    """未识别指标清单（stdStatus=unmapped 的项目名聚合）。"""
    with profile_context(pid):
        snap = hs.get_all()
        overrides = lab_std.load_overrides(_override_path(request))
        return {"items": lab_std.unmapped_summary(snap.get("labs") or [], overrides)}


@router.post("/labs/map")
def labs_map(request: Request, payload: dict = Body(...), _pid: str = Depends(resolve_profile)):
    """人工把原始项目名映射到标准指标。payload={name, analyteId}。"""
    name = payload.get("name", "")
    aid = payload.get("analyteId", "")
    if not isinstance(name, str) or not isinstance(aid, str):
        raise HTTPException(400, "项目名称和指标编号须为文本")
    try:
        lab_std.map_override(_override_path(request), name, aid)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@router.get("/originals")
def get_originals(pid: str = Depends(resolve_profile)):
    with hf.scope(pid):
        return hs.list_originals()


@router.get("/export")
def export_backup(pid: str = Depends(resolve_profile)):
    with profile_context(pid), hs._db_lock:
        payload = hs.export_payload()
    return JSONResponse(
        content=payload,
        media_type="application/json",
        headers={
            "Content-Disposition": 'attachment; filename="health-archive.json"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/import")
def import_backup(request: Request, data: dict = Body(...), pid: str = Depends(resolve_profile)):
    def write():
        sio.replace_snapshot(data)
        return {"ok": True, "labs": len(data.get("labs") or []), "reports": len(data.get("reports") or [])}

    return _write_snapshot(request, pid, write)


def _upload_payload(payload: dict) -> tuple[bytes, str]:
    """前端把文件读成 base64；这里统一解码并校验格式。"""
    text = str((payload or {}).get("fileBase64") or "")
    if text.startswith("data:"):
        text = text.split(",", 1)[-1]
    try:
        raw = _base64.b64decode(text, validate=True)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "文件内容无法读取，请选择导出的 ZIP / 数据库文件")
    kind = str((payload or {}).get("format") or "sqlite")
    if kind not in ("sqlite", "csv"):
        raise HTTPException(400, "格式只能是 sqlite 或 csv")
    return raw, kind


@router.get("/export/standard")
def export_standard(request: Request, format: str = Query("sqlite")):
    """导出所有档案的标准格式整包（ZIP），匿名、只写档案码；不按当前成员过滤。"""
    if format not in ("sqlite", "csv"):
        raise HTTPException(400, "格式只能是 sqlite 或 csv")
    workspace = request.app.state.workspace
    raw = sio.build_sqlite(workspace.checked_path(workspace.exports)) if format == "sqlite" else sio.build_csv()
    return Response(
        content=raw,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="health-archive-{format}.zip"'},
    )


@router.post("/import/standard/preview")
def preview_standard(request: Request, payload: dict = Body(...)):
    """只解析包并列出来源档案码与记录数，不写库。"""
    raw, kind = _upload_payload(payload)
    try:
        workspace = request.app.state.workspace
        return sio.preview(raw, kind, workspace.checked_path(workspace.imports))
    except sio.LegacyPackageError as e:
        raise HTTPException(400, str(e))
    except (ValueError, TypeError, KeyError, sqlite3.DatabaseError, zipfile.BadZipFile):
        raise HTTPException(400, "档案包格式无效")


@router.post("/import/standard")
def import_standard(request: Request, payload: dict = Body(...)):
    """按「来源档案码 → 目标档案码」导入；mode=replace 覆盖，mode=merge 跳过重复。"""
    raw, kind = _upload_payload(payload)
    mappings = payload.get("mappings") or []
    mode = str(payload.get("mode") or "merge")
    target_versions = payload.get("targetVersions")
    if target_versions is not None and not isinstance(target_versions, dict):
        raise HTTPException(400, "目标成员版本格式不正确")
    if not isinstance(mappings, list) or not mappings:
        raise HTTPException(400, "请先为每个来源档案码填写目标档案码")
    try:
        workspace = request.app.state.workspace
        return sio.apply_import(
            raw, kind, mappings, mode, workspace.checked_path(workspace.imports),
            request=request, target_versions=target_versions,
        )
    except sio.ImportConflict as e:
        raise HTTPException(409, str(e))
    except sio.MappingError as e:
        raise HTTPException(400, str(e))
    except sio.HistoryUnavailable as e:
        raise HTTPException(500, str(e))
    except sio.LegacyPackageError as e:
        raise HTTPException(400, str(e))
    except (AttributeError, KeyError, OverflowError, TypeError, ValueError, sqlite3.DatabaseError, zipfile.BadZipFile):
        raise HTTPException(400, "档案包格式无效")


@router.put("/labs")
def put_labs(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_labs, rows)


@router.put("/reports")
def put_reports(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_snapshot(request, pid, lambda: {
        "ok": True, "n": len(rows), "files": sio.replace_reports(rows),
    })


@router.put("/reports/bundle")
def put_reports_bundle(request: Request, payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    """报告、检验结果、就诊关联与 organizer（如资料箱归档状态）单一事务原子写入，避免部分保存并生成单个回退点。"""
    if not isinstance(payload, dict):
        raise HTTPException(400, "请求体格式无效")
    reports = payload.get("reports")
    labs = payload.get("labs")
    visit_link = payload.get("visitLink")
    organizer_patch = payload.get("organizerPatch")
    if reports is None and labs is None and visit_link is None and organizer_patch is None:
        raise HTTPException(400, "至少需要提供 reports、labs、visitLink 或 organizerPatch 之一")
    if reports is not None and not isinstance(reports, list):
        raise HTTPException(400, "reports 须为列表")
    if labs is not None and not isinstance(labs, list):
        raise HTTPException(400, "labs 须为列表")
    if visit_link is not None and not isinstance(visit_link, dict):
        raise HTTPException(400, "visitLink 格式无效")
    if organizer_patch is not None and not isinstance(organizer_patch, dict):
        raise HTTPException(400, "organizerPatch 须为对象")

    def write():
        out: dict = {"ok": True}
        if reports is not None:
            out["files"] = sio.replace_reports(reports)
            out["reports"] = len(reports)
        if labs is not None:
            hs.replace_labs(labs)
            out["labs"] = len(labs)
        if organizer_patch is not None:
            out["organizer"] = hs.patch_organizer(organizer_patch)
        if visit_link:
            vid = str(visit_link.get("visitId") or "").strip()
            rids_raw = visit_link.get("reportIds") or []
            if vid and isinstance(rids_raw, list):
                with hs.write_transaction() as c:
                    row = c.execute("SELECT revision FROM visit WHERE id=?", (vid,)).fetchone()
                    if row is None:
                        raise ValueError("关联就诊不存在")
                    existing_rows = c.execute(
                        "SELECT report_id FROM visit_reports WHERE visit_id=? ORDER BY created_at, report_id",
                        (vid,),
                    ).fetchall()
                    merged_ids: list[str] = [r["report_id"] for r in existing_rows]
                    seen = set(merged_ids)
                    for rid in rids_raw:
                        s = str(rid or "").strip()
                        if s and s not in seen:
                            if c.execute("SELECT 1 FROM reports WHERE id=?", (s,)).fetchone() is None:
                                raise ValueError("关联报告不存在")
                            seen.add(s)
                            merged_ids.append(s)
                    c.execute("DELETE FROM visit_reports WHERE visit_id=?", (vid,))
                    import time as _time
                    now = int(_time.time() * 1000)
                    if merged_ids:
                        c.executemany(
                            "INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at) VALUES (?,?,?)",
                            [(vid, rid, now + idx) for idx, rid in enumerate(merged_ids)],
                        )
                    primary = merged_ids[0] if merged_ids else ""
                    new_rev = int(row["revision"] or 0) + 1
                    c.execute("UPDATE visit SET report_id=?, revision=? WHERE id=?", (primary, new_rev, vid))
                    out["visitLinked"] = vid
        return out

    return _write_snapshot(request, pid, write, action="report.bundle")


@router.post("/reports/undo-batch")
def undo_import_batch(request: Request, payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    """精准撤销最近一次导入：新增检验执行删除，覆盖更新的检验恢复导入前原值，新建报告执行删除，不影响之后的其他档案修改。"""
    if not isinstance(payload, dict):
        raise HTTPException(400, "请求体格式无效")
    batch_id = str(payload.get("batchId") or "").strip()
    added_lab_ids_raw = payload.get("addedLabIds")
    added_lab_ids = (
        {str(x or "").strip() for x in added_lab_ids_raw if str(x or "").strip()}
        if isinstance(added_lab_ids_raw, list)
        else None
    )
    restore_labs_raw = payload.get("restoreLabs") or []
    restore_map: dict[str, dict] = {}
    if isinstance(restore_labs_raw, list):
        for item in restore_labs_raw:
            if isinstance(item, dict) and str(item.get("id") or "").strip():
                restore_map[str(item["id"]).strip()] = item
    report_ids = [str(r or "").strip() for r in (payload.get("reportIds") or []) if str(r or "").strip()]
    if not batch_id and not added_lab_ids and not restore_map and not report_ids:
        raise HTTPException(400, "缺少要撤销的导入差异参数")

    def write():
        with hs.write_transaction() as c:
            snap = hs.get_all(connection=c)
            removed_labs = 0
            restored_labs = 0
            cur_labs = snap.get("labs") or []
            if added_lab_ids is not None or restore_map or batch_id:
                next_labs: list[dict] = []
                for lab in cur_labs:
                    lid = str(lab.get("id") or "").strip()
                    if lid and lid in restore_map:
                        next_labs.append(restore_map[lid])
                        restored_labs += 1
                    elif added_lab_ids is not None:
                        if lid in added_lab_ids:
                            removed_labs += 1
                        else:
                            next_labs.append(lab)
                    elif batch_id and str(lab.get("batchId") or "") == batch_id:
                        removed_labs += 1
                    else:
                        next_labs.append(lab)
                if removed_labs or restored_labs:
                    hs.replace_labs(next_labs)
            removed_reports = 0
            if report_ids:
                rid_set = set(report_ids)
                kept_reports = [r for r in (snap.get("reports") or []) if str(r.get("id") or "") not in rid_set]
                removed_reports = len(snap.get("reports") or []) - len(kept_reports)
                if removed_reports:
                    sio.replace_reports(kept_reports)
                    for rid in rid_set:
                        c.execute("DELETE FROM visit_reports WHERE report_id=?", (rid,))
            return {
                "ok": True,
                "removedLabs": removed_labs,
                "restoredLabs": restored_labs,
                "removedReports": removed_reports,
            }

    return _write_snapshot(request, pid, write, action="report.undo_batch")


@router.put("/state")
def put_state(request: Request, data: dict = Body(...), pid: str = Depends(resolve_profile)):
    def write():
        hs.replace_state(data.get("weights") or [], data.get("done") or {}, data.get("body"))
        if "profileOverrides" in data:
            hs.replace_profile_overrides(data.get("profileOverrides") or {})
        return {"ok": True}

    return _write_snapshot(request, pid, write)


@router.put("/organizer")
def put_organizer(request: Request, patch: dict = Body(...), pid: str = Depends(resolve_profile)):
    def write():
        return {"ok": True, "organizer": hs.patch_organizer(patch)}

    return _write_snapshot(request, pid, write)


@router.put("/history")
def put_history(request: Request, data: dict = Body(...), pid: str = Depends(resolve_profile)):
    return _write_snapshot(request, pid, lambda: {"ok": True, "n": hs.replace_history(data)})


def _write_rows(request: Request, pid: str, replace: Callable, rows: list[dict]) -> dict:
    def write():
        replace(rows)
        return {"ok": True, "n": len(rows)}

    return _write_snapshot(request, pid, write)


@router.put("/vitals")
def put_vitals(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_vitals, rows)


@router.put("/symptoms")
def put_symptoms(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_symptoms, rows)


@router.put("/diet-days")
def put_diet_days(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, sio.replace_diet_days, rows)


@router.put("/diet-weeks")
def put_diet_weeks(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_diet_weeks, rows)


@router.put("/sleep-logs")
def put_sleep_logs(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_sleep_logs, rows)


@router.put("/issue-status")
def put_issue_status(request: Request, data: dict = Body(...), pid: str = Depends(resolve_profile)):
    return _write_snapshot(request, pid, lambda: {"ok": True, "n": hs.replace_issue_status(data)})


@router.put("/todos")
def put_todos(request: Request, rows: list[dict] = Body(...), pid: str = Depends(resolve_profile)):
    return _write_rows(request, pid, hs.replace_todo_items, rows)


router.include_router(recovery.router)

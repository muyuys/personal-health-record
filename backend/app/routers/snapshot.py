# -*- coding: utf-8 -*-
"""快照 / 整表替换接口 —— 与旧 health_server.py 数据层完全兼容。

按成员隔离：所有路由依赖 resolve_profile，最后在 profile_context(pid) 内调用 legacy。

接口（与原 server 对齐）：
  GET  /api/all            全量快照
  GET  /api/originals      报告原件清单
  GET  /api/export         带图片的 v2 备份（JSON）
  POST /api/import         导入 v2 备份
  PUT  /api/labs|reports|state|history|vitals|symptoms|diet-days|diet-weeks|
       sleep-logs|issue-status|todos   整表替换
"""
from __future__ import annotations

import base64 as _base64
import threading

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import Response

from .. import legacy
from .. import lab_std
from .. import standard_io as sio
from ..db import connect
from ..deps import profile_context, resolve_profile

router = APIRouter(prefix="/api", tags=["snapshot"])

# 按成员 pid 隔离的进程内快照缓存（单机 SQLite 热命中 <10ms）
_SNAPSHOT_CACHE: dict[str, dict] = {}
_SNAPSHOT_GEN: dict[str, int] = {}
_SNAPSHOT_LOCK = threading.Lock()


def invalidate_snapshot(pid: str | None = None) -> None:
    """失效指定成员的快照缓存；pid 为 None 时清空全部成员缓存。"""
    with _SNAPSHOT_LOCK:
        if pid is None:
            _SNAPSHOT_CACHE.clear()
            for k in list(_SNAPSHOT_GEN.keys()):
                _SNAPSHOT_GEN[k] = _SNAPSHOT_GEN.get(k, 0) + 1
            _SNAPSHOT_GEN["*"] = _SNAPSHOT_GEN.get("*", 0) + 1
        else:
            _SNAPSHOT_CACHE.pop(pid, None)
            _SNAPSHOT_GEN[pid] = _SNAPSHOT_GEN.get(pid, 0) + 1


@router.get("/all")
def get_all(pid: str = Depends(resolve_profile)):
    with _SNAPSHOT_LOCK:
        cached = _SNAPSHOT_CACHE.get(pid)
        if cached is not None:
            return cached
        gen = (_SNAPSHOT_GEN.get(pid, 0), _SNAPSHOT_GEN.get("*", 0))
    with profile_context(pid):
        snap = legacy.get_all()
        # legacy.get_all() 已合并读取 visit.revision；仅当老库/旧实现未返回时才回退补查
        visits = snap.get("visits") or []
        if visits and "revision" not in visits[0]:
            try:
                with connect() as c:
                    revs = {r["id"]: int(r["revision"] or 0) for r in c.execute("SELECT id, revision FROM visit")}
                for v in visits:
                    v["revision"] = revs.get(v["id"], 0)
            except Exception:  # noqa: BLE001  老库还没跑迁移时不应拖垮整个快照
                pass
    # 检验指标标准化：为每条 lab 派生 analyteId/valueStd/lowStd/highStd/method/stdStatus
    snap["labs"] = lab_std.enrich_labs(snap.get("labs") or [])
    with _SNAPSHOT_LOCK:
        if (_SNAPSHOT_GEN.get(pid, 0), _SNAPSHOT_GEN.get("*", 0)) == gen:
            _SNAPSHOT_CACHE[pid] = snap
    return snap


@router.get("/labs/analytes")
def labs_analytes():
    """标准指标字典全量（给前端筛选/维护页用）。"""
    return {"analytes": lab_std.list_analytes()}


@router.get("/labs/unmapped")
def labs_unmapped(pid: str = Depends(resolve_profile)):
    """未识别指标清单（stdStatus=unmapped 的项目名聚合）。"""
    with profile_context(pid):
        snap = legacy.get_all()
    return {"items": lab_std.unmapped_summary(snap.get("labs") or [])}


@router.post("/labs/map")
def labs_map(payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    """人工把原始项目名映射到标准指标。payload={name, analyteId}。"""
    name = (payload or {}).get("name", "")
    aid = (payload or {}).get("analyteId", "")
    try:
        lab_std.map_override(name, aid)
    except ValueError as e:
        raise HTTPException(400, str(e))
    # lab_map_overrides.json 为全局生效，清空全部成员快照缓存
    invalidate_snapshot(None)
    return {"ok": True}


@router.get("/originals")
def get_originals(pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        return legacy.list_originals()


@router.get("/export")
def export_backup(pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        return legacy.legacy.export_payload()


@router.post("/import")
def import_backup(data: dict = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        try:
            labs = data.get("labs") or []
            reports = data.get("reports") or []
            legacy.replace_labs(labs)
            legacy.replace_reports(reports)
            legacy.replace_state(data.get("weights") or [], data.get("done") or {}, data.get("body"))
            if "vitals" in data:
                legacy.replace_vitals(data.get("vitals") or [])
            if "symptoms" in data:
                legacy.replace_symptoms(data.get("symptoms") or [])
            if "dietDays" in data:
                legacy.replace_diet_days(data.get("dietDays") or [])
            if "dietWeeks" in data:
                legacy.replace_diet_weeks(data.get("dietWeeks") or [])
            if "sleepLogs" in data:
                legacy.replace_sleep_logs(data.get("sleepLogs") or [])
            if "issueStatus" in data:
                legacy.replace_issue_status(data.get("issueStatus") or {})
            if "todoItems" in data:
                legacy.replace_todo_items(data.get("todoItems") or [])
            if "profileOverrides" in data:
                legacy.replace_profile_overrides(data.get("profileOverrides") or {})
            hist = {k: data[k] for k in
                    ("allergies", "familyHistory", "surgeries", "visits", "medications")
                    if k in data}
            if hist:
                legacy.replace_history(hist)
            invalidate_snapshot(pid)
            return {"ok": True, "labs": len(labs), "reports": len(reports)}
        except Exception as e:  # noqa: BLE001
            raise HTTPException(400, f"导入失败：{e}")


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
def export_standard(format: str = Query("sqlite")):
    """导出所有档案的标准格式整包（ZIP），匿名、只写档案码；不按当前成员过滤。"""
    if format not in ("sqlite", "csv"):
        raise HTTPException(400, "格式只能是 sqlite 或 csv")
    try:
        raw = sio.build_sqlite() if format == "sqlite" else sio.build_csv()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"导出失败：{e}")
    return Response(
        content=raw,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="health-archive-{format}.zip"'},
    )


@router.post("/import/standard/preview")
def preview_standard(payload: dict = Body(...)):
    """只解析包并列出来源档案码与记录数，不写库。"""
    raw, kind = _upload_payload(payload)
    try:
        return sio.preview(raw, kind)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"预览失败：{e}")


@router.post("/import/standard")
def import_standard(payload: dict = Body(...)):
    """按「来源档案码 → 目标档案码」导入；mode=replace 覆盖，mode=merge 跳过重复。"""
    raw, kind = _upload_payload(payload)
    mappings = payload.get("mappings") or []
    mode = str(payload.get("mode") or "merge")
    if not isinstance(mappings, list) or not mappings:
        raise HTTPException(400, "请先为每个来源档案码填写目标档案码")
    try:
        return sio.apply_import(raw, kind, mappings, mode)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"导入失败：{e}")


@router.put("/labs")
def put_labs(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_labs(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/reports")
def put_reports(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        files = legacy.replace_reports(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows), "files": files}


@router.put("/state")
def put_state(data: dict = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_state(data.get("weights") or [], data.get("done") or {}, data.get("body"))
        if "profileOverrides" in data:
            legacy.replace_profile_overrides(data.get("profileOverrides") or {})
    invalidate_snapshot(pid)
    return {"ok": True}


@router.put("/history")
def put_history(data: dict = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        counts = legacy.replace_history(data)
    invalidate_snapshot(pid)
    return {"ok": True, "n": counts}


@router.put("/vitals")
def put_vitals(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_vitals(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/symptoms")
def put_symptoms(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_symptoms(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/diet-days")
def put_diet_days(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_diet_days(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/diet-weeks")
def put_diet_weeks(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_diet_weeks(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/sleep-logs")
def put_sleep_logs(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_sleep_logs(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}


@router.put("/issue-status")
def put_issue_status(data: dict = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        n = legacy.replace_issue_status(data)
    invalidate_snapshot(pid)
    return {"ok": True, "n": n}


@router.put("/todos")
def put_todos(rows: list = Body(...), pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        legacy.replace_todo_items(rows)
    invalidate_snapshot(pid)
    return {"ok": True, "n": len(rows)}

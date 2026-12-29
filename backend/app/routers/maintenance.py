# -*- coding: utf-8 -*-
"""数据维护中心：数据库完整性与版本状态、磁盘空间统计、失效附件检查、未引用原始文件扫描与安全清理。"""
from __future__ import annotations

import os
import re
import sqlite3
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request

import health_repository as hs
import health_schema
from ..deps import profile_context, resolve_profile
from . import recovery

router = APIRouter(prefix="/api/maintenance", tags=["maintenance"])

_SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]{1,160}\Z")


def _dir_size(path: Path) -> tuple[int, int]:
    if not path.is_dir():
        return 0, 0
    total = 0
    count = 0
    for root, _, files in os.walk(path):
        for fname in files:
            try:
                total += (Path(root) / fname).stat().st_size
                count += 1
            except OSError:
                pass
    return total, count


def _referenced_names(snap: dict[str, Any]) -> tuple[set[str], list[str]]:
    """使用统一附件引用入口区分有效引用与失效附件。"""
    referenced: set[str] = set()
    broken: list[str] = []
    for ref in hs.iter_snapshot_attachment_refs(snap):
        if ref.startswith("data:image/") or ref.startswith("data:application/pdf;base64,"):
            continue
        m = hs.FILE_URL.fullmatch(ref)
        if not m:
            broken.append(ref)
            continue
        name = m.group(1)
        referenced.add(name)
        if hs.attachment_path(name) is None:
            broken.append(name)
    return referenced, sorted(set(broken))


def _scan_orphans(referenced: set[str]) -> list[dict[str, Any]]:
    orphans: list[dict[str, Any]] = []
    for sub, folder in (("images", hs.image_dir()), ("diet_photos", hs.diet_photo_dir())):
        if not folder.is_dir():
            continue
        for entry in sorted(folder.iterdir(), key=lambda p: p.name):
            if not entry.is_file() or entry.name.startswith("."):
                continue
            if entry.name not in referenced:
                try:
                    st = entry.stat()
                except OSError:
                    continue
                orphans.append({
                    "filename": entry.name,
                    "dir": sub,
                    "size": st.st_size,
                    "mtime": int(st.st_mtime * 1000),
                })
    return orphans


@router.get("/summary")
def maintenance_summary(request: Request, pid: str = Depends(resolve_profile)):
    workspace = request.app.state.workspace
    db_path = workspace.member_db_path(pid)
    db_bytes = db_path.stat().st_size if db_path.is_file() else 0

    with profile_context(pid), hs._db_lock:
        snap = hs.get_all(profile_links=False)
        referenced, broken = _referenced_names(snap)
        orphans = _scan_orphans(referenced)
        img_bytes, img_count = _dir_size(hs.image_dir())
        diet_bytes, diet_count = _dir_size(hs.diet_photo_dir())
        bak_bytes, bak_count = _dir_size(hs._backup_dir())

        conn = sqlite3.connect(str(db_path))
        try:
            ic_row = conn.execute("PRAGMA integrity_check").fetchone()
            integrity = str(ic_row[0]) if ic_row else "unknown"
            uv_row = conn.execute("PRAGMA user_version").fetchone()
            user_version = int(uv_row[0]) if uv_row else 0
            jm_row = conn.execute("PRAGMA journal_mode").fetchone()
            journal_mode = str(jm_row[0]) if jm_row else ""
        finally:
            conn.close()

    # 未关联记录统计
    linked_report_ids: set[str] = set()
    for v in snap.get("visits") or []:
        if isinstance(v, dict):
            if v.get("reportId"):
                linked_report_ids.add(str(v["reportId"]).strip())
            for rid in v.get("reportIds") or []:
                if rid:
                    linked_report_ids.add(str(rid).strip())
    unlinked_reports = sum(
        1 for r in (snap.get("reports") or [])
        if isinstance(r, dict) and str(r.get("id") or "").strip() not in linked_report_ids
    )
    unlinked_labs = sum(
        1 for l in (snap.get("labs") or [])
        if isinstance(l, dict) and not str(l.get("reportId") or "").strip()
    )

    rec_count = 0
    if not getattr(request.app.state, "deployed", False) and workspace.adapter == "local":
        try:
            rec_count = len(recovery._iter_files(workspace, recovery._recovery_dir(workspace)))
        except Exception:  # noqa: BLE001
            rec_count = 0

    return {
        "runtime": {
            "profile": pid,
            "workspaceName": workspace.name,
            "adapter": workspace.adapter,
            "sqliteVersion": sqlite3.sqlite_version,
            "schemaVersion": getattr(health_schema, "SCHEMA_VERSION", user_version),
            "dbUserVersion": user_version,
            "journalMode": journal_mode,
            "integrity": integrity,
            "integrityOk": integrity.lower() == "ok",
        },
        "storage": {
            "dbBytes": db_bytes,
            "imagesBytes": img_bytes,
            "imagesCount": img_count,
            "dietBytes": diet_bytes,
            "dietCount": diet_count,
            "backupsBytes": bak_bytes,
            "backupsCount": bak_count,
            "totalBytes": db_bytes + img_bytes + diet_bytes + bak_bytes,
        },
        "health": {
            "unlinkedReports": unlinked_reports,
            "unlinkedLabs": unlinked_labs,
            "brokenAttachments": broken,
            "orphanFiles": orphans,
            "orphanTotalBytes": sum(item["size"] for item in orphans),
            "recoveryPoints": rec_count,
        },
    }


@router.post("/clean-orphans")
def clean_orphan_files(request: Request, payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    """安全清理未被引用的原始文件：在锁内二次校验确实未被快照引用后才删除。"""
    if getattr(request.app.state, "deployed", False):
        raise HTTPException(403, "该清理操作仅供本机服务使用")
    raw_names = (payload or {}).get("filenames")
    if not isinstance(raw_names, list) or not raw_names:
        raise HTTPException(400, "请选择要清理的未引用文件")
    requested = {str(n or "").strip() for n in raw_names if _SAFE_NAME.fullmatch(str(n or "").strip())}
    if not requested:
        raise HTTPException(400, "文件名无效")

    removed: list[str] = []
    skipped_referenced: list[str] = []
    freed_bytes = 0
    with profile_context(pid), hs._db_lock:
        snap = hs.get_all(profile_links=False)
        referenced, _ = _referenced_names(snap)
        for name in sorted(requested):
            if name in referenced:
                skipped_referenced.append(name)
                continue
            for folder in (hs.image_dir(), hs.diet_photo_dir()):
                target = folder / name
                if target.is_file():
                    try:
                        size = target.stat().st_size
                        target.unlink()
                        removed.append(name)
                        freed_bytes += size
                    except OSError:
                        pass
                    break
    return {
        "ok": True,
        "removed": removed,
        "skippedReferenced": skipped_referenced,
        "freedBytes": freed_bytes,
    }

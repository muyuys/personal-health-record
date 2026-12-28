# -*- coding: utf-8 -*-
"""当前成员写前回退点：保存、校验、列表与恢复。"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import tempfile
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, Body, Depends, HTTPException, Request

import health_repository as hs
from .. import standard_io as sio
from ..deps import profile_context, resolve_profile

router = APIRouter(prefix="/recovery", tags=["recovery"])

FORMAT = "health-recovery"
VERSION = 1
KEEP = 20
MAX_RECORD = 64 * 1024 * 1024
_ID = re.compile(r"[0-9a-f]{32}\Z")
_FILE = re.compile(r"(\d{13})-([0-9a-f]{32})\.json\Z")
_FIELDS = ("format", "version", "id", "profile", "at", "action", "counts", "snapshot")
_ALL_FIELDS = {*_FIELDS, "digest"}


class _Invalid(ValueError):
    pass


def _local_workspace(request: Request):
    if getattr(request.app.state, "deployed", False):
        raise HTTPException(403, "该接口仅供本机服务使用")
    workspace = getattr(request.app.state, "workspace", None)
    if workspace is None or workspace.adapter != "local" or not workspace.is_connected():
        raise HTTPException(403, "当前工作区不支持本机回退点")
    return workspace


def _can_save(request: Request) -> bool:
    if getattr(request.app.state, "deployed", False):
        return False
    workspace = getattr(request.app.state, "workspace", None)
    return workspace is not None and workspace.adapter == "local" and workspace.is_connected()


def _recovery_dir(workspace):
    """成员私有备份目录下的 recovery 子目录，受 workspace.checked_path 边界约束。"""
    base = hs._backup_dir()
    return workspace.checked_path(base / "recovery")


def _snapshot(connection) -> dict:
    snap = hs.get_all(connection=connection, profile_links=False)
    return {key: snap.get(key) for key in sio.ALL_KEYS if key in snap}


def _counts(snapshot: dict) -> dict[str, int]:
    out: dict[str, int] = {}
    for key in sio.ALL_KEYS:
        if key in snapshot:
            value = snapshot[key]
            out[key] = len(value) if isinstance(value, (list, dict)) else 0
    return out


def _digest(body: dict) -> str:
    raw = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _atomic_write(workspace, directory: Path, target: Path, raw: bytes) -> None:
    with tempfile.TemporaryDirectory(prefix="recovery-", dir=directory) as staging:
        tmp = Path(staging) / target.name
        tmp.write_bytes(raw)
        os.replace(tmp, target)


def _next_at(directory: Path) -> int:
    latest = 0
    try:
        entries = list(directory.iterdir())
    except OSError:
        entries = []
    for entry in entries:
        match = _FILE.fullmatch(entry.name)
        if match:
            latest = max(latest, int(match.group(1)))
    return max(int(time.time() * 1000), latest + 1)


def save_before_write(request: Request, pid: str, connection, action: str, *, required: bool = False) -> dict | None:
    """在成员写事务锁内保存当前档案写前回退点；失败时抛错阻止本次写入。"""
    if not _can_save(request):
        if required:
            raise HTTPException(500, "写前回退点不可用，本次修改未生效")
        return None
    workspace = request.app.state.workspace
    try:
        directory = _recovery_dir(workspace)
        directory.mkdir(parents=True, exist_ok=True)
        directory = workspace.checked_path(directory)
        snapshot = _snapshot(connection)
        counts = _counts(snapshot)
        rid = uuid.uuid4().hex
        at = _next_at(directory)
        body = {
            "format": FORMAT,
            "version": VERSION,
            "id": rid,
            "profile": pid,
            "at": at,
            "action": str(action or "write"),
            "counts": counts,
            "snapshot": snapshot,
        }
        record = {**body, "digest": _digest(body)}
        raw = json.dumps(
            record, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode("utf-8")
        if len(raw) > MAX_RECORD:
            raise ValueError("回退点过大")
        target = workspace.checked_path(directory / f"{at:013d}-{rid}.json")
        _atomic_write(workspace, directory, target, raw)
    except (OSError, ValueError, TypeError, KeyError, OverflowError):
        raise HTTPException(500, "写前回退点保存失败，本次修改未生效") from None
    # 保存成功后清理旧回退点；清理失败不应回滚已完成的写入。
    try:
        _prune(workspace, directory)
    except (OSError, ValueError):
        pass
    return {"path": target, "id": rid}


def discard(point) -> None:
    path = (point or {}).get("path")
    if path is None:
        return
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _valid_counts(value) -> bool:
    return isinstance(value, dict) and all(
        isinstance(key, str) and type(count) is int and count >= 0 for key, count in value.items()
    )


def _read_record(workspace, pid: str, path: Path, ident: str) -> dict:
    name = _FILE.fullmatch(path.name)
    if not name or name.group(2) != ident:
        raise _Invalid()
    try:
        if path.stat().st_size > MAX_RECORD:
            raise _Invalid()
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        raise _Invalid() from error
    try:
        record = json.loads(text)
    except ValueError as error:
        raise _Invalid() from error
    if not isinstance(record, dict) or set(record) != _ALL_FIELDS:
        raise _Invalid()
    if record.get("format") != FORMAT or type(record.get("version")) is not int:
        raise _Invalid()
    if record["version"] != VERSION or record.get("id") != ident or not _ID.fullmatch(ident):
        raise _Invalid()
    if record.get("profile") != pid:
        raise _Invalid()
    at = record.get("at")
    action = record.get("action")
    if type(at) is not int or at != int(name.group(1)) or at < 0:
        raise _Invalid()
    if not isinstance(action, str) or not action:
        raise _Invalid()
    counts = record.get("counts")
    snapshot = record.get("snapshot")
    if not _valid_counts(counts) or not isinstance(snapshot, dict):
        raise _Invalid()
    if any(key not in sio.ALL_KEYS for key in snapshot):
        raise _Invalid()
    for key, value in snapshot.items():
        if key in sio.DICT_KEYS:
            if not isinstance(value, dict):
                raise _Invalid()
        elif not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            raise _Invalid()
    if _counts(snapshot) != counts:
        raise _Invalid()
    expected = record.get("digest")
    body = {key: record.get(key) for key in _FIELDS}
    try:
        actual = _digest(body)
    except (TypeError, ValueError, OverflowError) as error:
        raise _Invalid() from error
    if not isinstance(expected, str) or not hmac.compare_digest(expected, actual):
        raise _Invalid()
    return record


def _iter_files(workspace, directory: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    out: list[Path] = []
    try:
        entries = list(directory.iterdir())
    except OSError:
        return []
    for path in entries:
        if not _FILE.fullmatch(path.name):
            continue
        try:
            out.append(workspace.checked_path(path))
        except (OSError, ValueError):
            continue
    return out


def _prune(workspace, directory: Path) -> None:
    files = _iter_files(workspace, directory)
    files.sort(key=lambda path: path.name, reverse=True)
    for path in files[KEEP:]:
        try:
            path.unlink()
        except OSError:
            pass


def _request_id(payload: dict) -> str:
    raw = payload.get("id") if isinstance(payload, dict) else None
    if not isinstance(raw, str) or not _ID.fullmatch(raw):
        raise HTTPException(400, "回退点编号无效")
    return raw


def _load_target(workspace, ident: str) -> Path:
    directory = _recovery_dir(workspace)
    if not directory.is_dir():
        raise HTTPException(404, "回退点不存在")
    for path in _iter_files(workspace, directory):
        match = _FILE.fullmatch(path.name)
        if match and match.group(2) == ident and path.is_file():
            return path
    raise HTTPException(404, "回退点不存在")


def _missing_attachments(pid: str, snapshot: dict) -> int:
    refs: list[str] = []
    for report in snapshot.get("reports") or []:
        value = report.get("file")
        if isinstance(value, str) and value.strip():
            refs.append(value.strip())
    for day in snapshot.get("dietDays") or []:
        photo = day.get("photo") or ""
        if isinstance(photo, str) and photo.lstrip().startswith("{"):
            try:
                parsed = json.loads(photo)
            except ValueError:
                parsed = None
            values = parsed.values() if isinstance(parsed, dict) else [photo]
        elif isinstance(photo, dict):
            values = photo.values()
        else:
            values = [photo] if photo else []
        for value in values:
            if isinstance(value, str) and value.strip():
                refs.append(value.strip())
    missing: set[str] = set()
    for ref in refs:
        if ref.startswith("data:image/"):
            continue
        match = hs.FILE_URL.fullmatch(ref)
        if not match:
            missing.add(ref)
            continue
        member = ref.partition("?profile=")[2]
        if member and member != pid:
            missing.add(ref)
            continue
        name = match.group(1)
        try:
            path = hs.attachment_path(name)
        except (OSError, ValueError):
            path = None
        if path is None:
            missing.add(name)
    return len(missing)


@router.get("")
def list_recovery(request: Request, pid: str = Depends(resolve_profile)):
    workspace = _local_workspace(request)
    items = []
    with profile_context(pid):
        try:
            directory = _recovery_dir(workspace)
            files = _iter_files(workspace, directory)
        except (OSError, ValueError):
            raise HTTPException(500, "回退点目录不可用") from None
        for path in files:
            try:
                record = _read_record(workspace, pid, path, path.stem[-32:])
            except _Invalid:
                continue
            items.append({
                "id": record["id"],
                "at": record["at"],
                "action": record["action"],
                "counts": {key: int(value) for key, value in record["counts"].items()},
            })
    items.sort(key=lambda item: (item["at"], item["id"]), reverse=True)
    return {"items": items}


@router.post("/verify")
def verify_recovery(request: Request, payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    workspace = _local_workspace(request)
    ident = _request_id(payload)
    with profile_context(pid):
        try:
            target = _load_target(workspace, ident)
            record = _read_record(workspace, pid, target, ident)
        except HTTPException:
            raise
        except _Invalid:
            return {"ok": False, "missing": 0, "counts": {}}
        except (OSError, ValueError):
            raise HTTPException(500, "回退点读取失败") from None
        missing = _missing_attachments(pid, record["snapshot"])
        return {
            "ok": missing == 0,
            "missing": missing,
            "counts": {key: int(value) for key, value in record["counts"].items()},
        }


@router.post("/restore")
def restore_recovery(request: Request, payload: dict = Body(...), pid: str = Depends(resolve_profile)):
    workspace = _local_workspace(request)
    ident = _request_id(payload)
    if payload.get("confirm") is not True:
        raise HTTPException(400, "请确认恢复操作")
    with profile_context(pid):
        try:
            target = _load_target(workspace, ident)
            record = _read_record(workspace, pid, target, ident)
        except HTTPException:
            raise
        except _Invalid:
            raise HTTPException(400, "回退点完整性校验失败，已拒绝恢复") from None
        except (OSError, ValueError):
            raise HTTPException(500, "回退点读取失败") from None
        missing = _missing_attachments(pid, record["snapshot"])
        if missing:
            raise HTTPException(400, f"回退点缺少 {missing} 个附件，已拒绝恢复")
        snapshot = record["snapshot"]
        counts = {key: int(value) for key, value in record["counts"].items()}

    from .snapshot import _write_snapshot

    def write():
        sio.replace_snapshot(snapshot)
        return {"ok": True, "restored": ident, "missing": 0, "counts": counts}

    return _write_snapshot(request, pid, write, action="recovery.restore")

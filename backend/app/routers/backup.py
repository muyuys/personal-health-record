# -*- coding: utf-8 -*-
"""全量备份中心：所有成员数据库 + 资料箱与原始附件的全量备份、自动备份、异盘备份、可选加密、完整性校验与恢复前差异预览。"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import shutil
import sqlite3
import struct
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import Response

import health_repository as hs
import health_services as hf
from ..deps import profile_context

router = APIRouter(prefix="/api/backup", tags=["backup"])

FORMAT = "health-full-backup"
VERSION = 1
ENC_MAGIC = b"HEBK1\x00"
PBKDF2_ITERS = 200_000
_SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]{1,160}\Z")
_BACKUP_EXTS = (".zip", ".hbak")
_DEFAULT_SETTINGS = {
    "autoEnabled": True,
    "retentionDays": 30,
    "maxBackups": 30,
    "targetDir": "",
    "lastBackupAt": "",
    "lastBackupFile": "",
    "lastBackupEncrypted": False,
    "lastBackupSize": 0,
}


def _require_local(request: Request):
    if getattr(request.app.state, "deployed", False):
        raise HTTPException(403, "全量备份中心仅供本机服务使用")
    workspace = getattr(request.app.state, "workspace", None)
    if workspace is None or workspace.adapter != "local" or not workspace.is_connected():
        raise HTTPException(403, "当前工作区不支持本机全量备份")
    return workspace


def _settings_path(workspace) -> Path:
    return workspace.checked_path(workspace.db_path.with_name("backup_settings.json"))


def _load_settings(workspace) -> dict[str, Any]:
    path = _settings_path(workspace)
    out = dict(_DEFAULT_SETTINGS)
    if path.is_file():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                out.update({k: raw[k] for k in _DEFAULT_SETTINGS if k in raw})
        except (OSError, ValueError):
            pass
    out["autoEnabled"] = bool(out.get("autoEnabled", True))
    out["retentionDays"] = max(1, min(3650, int(out.get("retentionDays") or 30)))
    out["maxBackups"] = max(1, min(500, int(out.get("maxBackups") or 30)))
    out["targetDir"] = str(out.get("targetDir") or "").strip()
    return out


def _save_settings(workspace, settings: dict[str, Any]) -> dict[str, Any]:
    path = _settings_path(workspace)
    clean = {k: settings.get(k, _DEFAULT_SETTINGS[k]) for k in _DEFAULT_SETTINGS}
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return clean


def _resolve_backup_dir(workspace, target_dir: str = "") -> Path:
    custom = str(target_dir or "").strip()
    if custom:
        if "\x00" in custom:
            raise HTTPException(400, "备份目录路径无效")
        try:
            p = Path(custom).expanduser().resolve()
            p.mkdir(parents=True, exist_ok=True)
            probe = p / f".health-write-probe-{secrets.token_hex(4)}"
            probe.write_bytes(b"ok")
            probe.unlink(missing_ok=True)
            return p
        except OSError as exc:
            raise HTTPException(400, f"自定义备份目录不可写：{exc}") from None
    default_dir = workspace.checked_path(workspace.backups / "full")
    default_dir.mkdir(parents=True, exist_ok=True)
    return default_dir


# ---------------------------------------------------------------- 加密/解密（纯标准库认证加密）


def _derive_keys(password: str, salt: bytes) -> tuple[bytes, bytes]:
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERS, dklen=64)
    return dk[:32], dk[32:]


def _ctr_xor(data: bytes, enc_key: bytes, nonce: bytes) -> bytes:
    out = bytearray(len(data))
    mv = memoryview(data)
    offset = 0
    counter = 0
    total = len(data)
    while offset < total:
        block = hashlib.sha256(enc_key + nonce + struct.pack(">Q", counter)).digest()
        chunk = mv[offset : offset + 32]
        n = len(chunk)
        for i in range(n):
            out[offset + i] = chunk[i] ^ block[i]
        offset += n
        counter += 1
    return bytes(out)


def encrypt_backup_bytes(plain: bytes, password: str) -> bytes:
    if not password:
        raise ValueError("加密密码不能为空")
    salt = secrets.token_bytes(16)
    nonce = secrets.token_bytes(16)
    enc_key, mac_key = _derive_keys(password, salt)
    cipher = _ctr_xor(plain, enc_key, nonce)
    tag = hmac.new(mac_key, ENC_MAGIC + salt + nonce + cipher, hashlib.sha256).digest()
    return ENC_MAGIC + salt + nonce + tag + cipher


def decrypt_backup_bytes(raw: bytes, password: str) -> bytes:
    if not raw.startswith(ENC_MAGIC):
        return raw
    if not password:
        raise ValueError("该备份已加密，请输入备份密码")
    if len(raw) < len(ENC_MAGIC) + 16 + 16 + 32:
        raise ValueError("加密备份文件损坏")
    pos = len(ENC_MAGIC)
    salt = raw[pos : pos + 16]
    pos += 16
    nonce = raw[pos : pos + 16]
    pos += 16
    tag = raw[pos : pos + 32]
    cipher = raw[pos + 32 :]
    enc_key, mac_key = _derive_keys(password, salt)
    expected = hmac.new(mac_key, ENC_MAGIC + salt + nonce + cipher, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("密码错误或备份文件已损坏")
    return _ctr_xor(cipher, enc_key, nonce)


# ---------------------------------------------------------------- 成员枚举与快照统计


def _list_members(workspace) -> list[dict[str, str]]:
    try:
        profiles = hf.list_profiles()
    except Exception:  # noqa: BLE001
        profiles = []
    if not profiles:
        return [{"id": "default", "label": "默认成员"}]
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in profiles:
        pid = str(item.get("id") or "").strip()
        if not pid or pid in seen:
            continue
        seen.add(pid)
        out.append({"id": pid, "label": str(item.get("label") or item.get("name") or pid)})
    if "default" not in seen:
        out.insert(0, {"id": "default", "label": "默认成员"})
    return out


def _member_counts(snap: dict[str, Any]) -> dict[str, int]:
    org = snap.get("organizer") if isinstance(snap.get("organizer"), dict) else {}
    inbox = org.get("inbox") if isinstance(org.get("inbox"), list) else []
    follow_ups = org.get("followUps") if isinstance(org.get("followUps"), list) else []
    return {
        "visits": len(snap.get("visits") or []),
        "reports": len(snap.get("reports") or []),
        "labs": len(snap.get("labs") or []),
        "medications": len(snap.get("medications") or []),
        "vitals": len(snap.get("vitals") or []),
        "weights": len(snap.get("weights") or []),
        "symptoms": len(snap.get("symptoms") or []),
        "todos": len(snap.get("todoItems") or []),
        "followUps": len(follow_ups),
        "inbox": len(inbox),
        "attachments": len(hs.iter_snapshot_attachment_refs(snap)),
    }


def _sqlite_backup_bytes(db_path: Path) -> bytes:
    with tempfile.TemporaryDirectory(prefix="health-db-bak-") as td:
        dst_path = Path(td) / "health.db"
        src = sqlite3.connect(str(db_path))
        dst = sqlite3.connect(str(dst_path))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        return dst_path.read_bytes()


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ---------------------------------------------------------------- 创建全量备份


def build_full_backup_zip(workspace, *, note: str = "") -> tuple[bytes, dict[str, Any]]:
    members = _list_members(workspace)
    manifest_members: list[dict[str, Any]] = []
    hashes: dict[str, str] = {}
    buf = io.BytesIO()

    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        def add_bytes(arcname: str, data: bytes):
            zf.writestr(arcname, data)
            hashes[arcname] = _sha256_bytes(data)

        # 顶层元数据文件
        for fname in ("profiles.json", "lab_map_overrides.json"):
            p = workspace.db_path.with_name(fname)
            if p.is_file():
                add_bytes(f"meta/{fname}", p.read_bytes())

        for member in members:
            pid = member["id"]
            db_path = workspace.member_db_path(pid)
            if not db_path.is_file():
                continue
            with profile_context(pid), hs._db_lock:
                snap = hs.get_all(profile_links=False)
                counts = _member_counts(snap)
                db_bytes = _sqlite_backup_bytes(db_path)
                db_arc = f"members/{pid}/health.db"
                add_bytes(db_arc, db_bytes)

                member_files: list[str] = []
                for sub, folder in (("images", hs.image_dir()), ("diet_photos", hs.diet_photo_dir())):
                    if not folder.is_dir():
                        continue
                    for entry in sorted(folder.iterdir(), key=lambda x: x.name):
                        if not entry.is_file():
                            continue
                        arc = f"members/{pid}/{sub}/{entry.name}"
                        add_bytes(arc, entry.read_bytes())
                        member_files.append(arc)

                manifest_members.append({
                    "id": pid,
                    "label": member["label"],
                    "dbFile": db_arc,
                    "files": member_files,
                    "counts": counts,
                    "attachmentRefs": hs.iter_snapshot_attachment_refs(snap),
                })

        manifest = {
            "format": FORMAT,
            "version": VERSION,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "workspaceName": workspace.name,
            "note": str(note or "").strip(),
            "members": manifest_members,
            "sha256": hashes,
        }
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))

    return buf.getvalue(), manifest


def _prune_backups(directory: Path, retention_days: int, max_backups: int) -> int:
    files = [
        p for p in directory.iterdir()
        if p.is_file() and p.name.startswith("health-full-") and p.suffix.lower() in _BACKUP_EXTS
    ]
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    cutoff = time.time() - retention_days * 86400
    removed = 0
    for idx, p in enumerate(files):
        if idx >= max_backups or (idx > 0 and p.stat().st_mtime < cutoff):
            try:
                p.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _create_and_store_backup(
    workspace,
    *,
    password: str = "",
    note: str = "",
    target_dir: str = "",
    prefix: str = "health-full",
) -> dict[str, Any]:
    settings = _load_settings(workspace)
    dest_dir = _resolve_backup_dir(workspace, target_dir or settings["targetDir"])
    zip_bytes, manifest = build_full_backup_zip(workspace, note=note)
    encrypted = bool(password)
    payload = encrypt_backup_bytes(zip_bytes, password) if encrypted else zip_bytes
    stamp = time.strftime("%Y%m%d-%H%M%S")
    ext = ".hbak" if encrypted else ".zip"
    filename = f"{prefix}-{stamp}-{secrets.token_hex(3)}{ext}"
    target = dest_dir / filename
    tmp = dest_dir / f".{filename}.tmp"
    tmp.write_bytes(payload)
    os.replace(tmp, target)

    _prune_backups(dest_dir, settings["retentionDays"], settings["maxBackups"])

    settings["lastBackupAt"] = manifest["createdAt"]
    settings["lastBackupFile"] = filename
    settings["lastBackupEncrypted"] = encrypted
    settings["lastBackupSize"] = len(payload)
    _save_settings(workspace, settings)

    return {
        "filename": filename,
        "path": str(target),
        "size": len(payload),
        "encrypted": encrypted,
        "createdAt": manifest["createdAt"],
        "members": manifest["members"],
        "fileCount": len(manifest["sha256"]),
        "note": manifest["note"],
    }


def _list_backup_files(directory: Path) -> list[dict[str, Any]]:
    if not directory.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for p in directory.iterdir():
        if not p.is_file() or p.suffix.lower() not in _BACKUP_EXTS:
            continue
        if p.name.startswith("."):
            continue
        try:
            st = p.stat()
            head = p.open("rb").read(len(ENC_MAGIC))
        except OSError:
            continue
        out.append({
            "filename": p.name,
            "size": st.st_size,
            "mtime": int(st.st_mtime * 1000),
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(st.st_mtime)),
            "encrypted": head == ENC_MAGIC,
        })
    out.sort(key=lambda item: item["mtime"], reverse=True)
    return out


# ---------------------------------------------------------------- 校验与差异预览


def verify_backup_bytes(raw: bytes, password: str = "") -> dict[str, Any]:
    encrypted = raw.startswith(ENC_MAGIC)
    try:
        plain = decrypt_backup_bytes(raw, password)
    except ValueError as exc:
        return {"ok": False, "encrypted": encrypted, "error": str(exc), "issues": [str(exc)]}

    issues: list[str] = []
    try:
        zf = zipfile.ZipFile(io.BytesIO(plain), "r")
    except zipfile.BadZipFile:
        return {"ok": False, "encrypted": encrypted, "error": "备份包不是有效的 ZIP 文件", "issues": ["ZIP 格式无效"]}

    with zf:
        if "manifest.json" not in zf.namelist():
            return {"ok": False, "encrypted": encrypted, "error": "缺少 manifest.json", "issues": ["缺少 manifest.json"]}
        try:
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        except (ValueError, UnicodeError):
            return {"ok": False, "encrypted": encrypted, "error": "manifest.json 解析失败", "issues": ["manifest.json 损坏"]}

        if manifest.get("format") != FORMAT or manifest.get("version") != VERSION:
            issues.append("备份格式或版本不匹配")

        hashes = manifest.get("sha256") or {}
        namelist = set(zf.namelist())
        checked_files = 0
        for arcname, expected_hash in hashes.items():
            if arcname not in namelist:
                issues.append(f"缺少文件：{arcname}")
                continue
            actual = _sha256_bytes(zf.read(arcname))
            if not hmac.compare_digest(actual, str(expected_hash)):
                issues.append(f"校验和不匹配：{arcname}")
            checked_files += 1

        # 逐成员检验 SQLite 完整性和附件引用
        members = manifest.get("members") or []
        with tempfile.TemporaryDirectory(prefix="health-verify-") as td:
            for member in members:
                pid = str(member.get("id") or "default")
                db_arc = str(member.get("dbFile") or "")
                if db_arc not in namelist:
                    issues.append(f"成员 {pid} 缺少数据库文件")
                    continue
                db_tmp = Path(td) / f"{pid}.db"
                db_tmp.write_bytes(zf.read(db_arc))
                try:
                    conn = sqlite3.connect(str(db_tmp))
                    row = conn.execute("PRAGMA integrity_check").fetchone()
                    conn.close()
                    if not row or str(row[0]).lower() != "ok":
                        issues.append(f"成员 {pid} 数据库完整性检查失败")
                except sqlite3.Error as exc:
                    issues.append(f"成员 {pid} 数据库无法打开：{exc}")

                # 检查附件引用是否都在备份包内
                archived_names = {Path(f).name for f in (member.get("files") or [])}
                for ref in member.get("attachmentRefs") or []:
                    if isinstance(ref, str) and ref.startswith("data:"):
                        continue
                    m = hs.FILE_URL.fullmatch(str(ref)) if isinstance(ref, str) else None
                    if m and m.group(1) not in archived_names:
                        issues.append(f"成员 {pid} 缺少附件原件：{m.group(1)}")

    return {
        "ok": len(issues) == 0,
        "encrypted": encrypted,
        "createdAt": manifest.get("createdAt") or "",
        "workspaceName": manifest.get("workspaceName") or "",
        "note": manifest.get("note") or "",
        "checkedFiles": checked_files,
        "members": manifest.get("members") or [],
        "issues": issues,
    }


def _load_backup_bytes(workspace, payload: dict[str, Any]) -> tuple[bytes, str]:
    filename = str(payload.get("filename") or "").strip()
    b64 = str(payload.get("fileBase64") or "").strip()
    if b64:
        if b64.startswith("data:"):
            b64 = b64.split(",", 1)[-1]
        try:
            return base64.b64decode(b64, validate=True), "uploaded"
        except Exception:  # noqa: BLE001
            raise HTTPException(400, "上传的备份文件无法解码") from None
    if not filename or not _SAFE_NAME.fullmatch(filename):
        raise HTTPException(400, "请指定有效的备份文件名或上传备份文件")
    settings = _load_settings(workspace)
    directory = _resolve_backup_dir(workspace, settings["targetDir"])
    target = directory / filename
    if not target.is_file():
        raise HTTPException(404, "备份文件不存在")
    return target.read_bytes(), filename


def _build_restore_diff(workspace, verified: dict[str, Any]) -> list[dict[str, Any]]:
    current_members = {m["id"]: m for m in _list_members(workspace)}
    current_counts: dict[str, dict[str, int]] = {}
    for pid in current_members:
        if workspace.member_db_path(pid).is_file():
            with profile_context(pid):
                current_counts[pid] = _member_counts(hs.get_all(profile_links=False))

    backup_members = {str(m.get("id") or ""): m for m in (verified.get("members") or []) if m.get("id")}
    all_ids = list(dict.fromkeys([*backup_members.keys(), *current_members.keys()]))
    diffs: list[dict[str, Any]] = []
    for pid in all_ids:
        cur = current_counts.get(pid) or {}
        bak = (backup_members.get(pid) or {}).get("counts") or {}
        label = (backup_members.get(pid) or {}).get("label") or (current_members.get(pid) or {}).get("label") or pid
        status = "updated"
        if pid not in current_members:
            status = "added_from_backup"
        elif pid not in backup_members:
            status = "kept_local_only"
        fields = sorted(set(cur.keys()) | set(bak.keys()))
        changes = {k: {"current": int(cur.get(k) or 0), "backup": int(bak.get(k) or 0), "delta": int(bak.get(k) or 0) - int(cur.get(k) or 0)} for k in fields}
        diffs.append({"id": pid, "label": label, "status": status, "changes": changes})
    return diffs


def apply_full_restore(workspace, raw: bytes, password: str = "") -> dict[str, Any]:
    verified = verify_backup_bytes(raw, password)
    if not verified["ok"]:
        raise HTTPException(400, "备份校验失败：" + "；".join(verified.get("issues") or [verified.get("error") or "文件无效"]))

    # 恢复前先保存一份安全备份，防止误操作
    safety = _create_and_store_backup(workspace, note="恢复前自动安全备份", prefix="health-full-prerestore")

    plain = decrypt_backup_bytes(raw, password)
    restored_members: list[str] = []
    restored_files = 0
    with zipfile.ZipFile(io.BytesIO(plain), "r") as zf:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        namelist = set(zf.namelist())
        for fname in ("profiles.json", "lab_map_overrides.json"):
            arc = f"meta/{fname}"
            if arc in namelist:
                dst = workspace.checked_path(workspace.db_path.with_name(fname))
                tmp = dst.with_suffix(dst.suffix + ".tmp")
                tmp.write_bytes(zf.read(arc))
                os.replace(tmp, dst)

        for member in manifest.get("members") or []:
            pid = str(member.get("id") or "default")
            db_arc = str(member.get("dbFile") or "")
            if db_arc not in namelist:
                continue
            dst_db = workspace.member_db_path(pid)
            dst_db.parent.mkdir(parents=True, exist_ok=True)
            tmp_db = dst_db.with_suffix(".db.restore-tmp")
            tmp_db.write_bytes(zf.read(db_arc))
            with hs._db_lock:
                os.replace(tmp_db, dst_db)
                for wal_suffix in ("-wal", "-shm"):
                    wal = Path(str(dst_db) + wal_suffix)
                    wal.unlink(missing_ok=True)

            with profile_context(pid):
                img_dir = hs.image_dir()
                diet_dir = hs.diet_photo_dir()
                img_dir.mkdir(parents=True, exist_ok=True)
                diet_dir.mkdir(parents=True, exist_ok=True)
                for arc in member.get("files") or []:
                    if arc not in namelist:
                        continue
                    parts = arc.split("/")
                    if len(parts) < 4:
                        continue
                    sub, fname = parts[2], parts[3]
                    if not _SAFE_NAME.fullmatch(fname):
                        continue
                    target_dir = img_dir if sub == "images" else diet_dir
                    target_path = target_dir / fname
                    tmp_f = target_dir / f".{fname}.tmp"
                    tmp_f.write_bytes(zf.read(arc))
                    os.replace(tmp_f, target_path)
                    restored_files += 1
            restored_members.append(pid)

    return {
        "ok": True,
        "restoredMembers": restored_members,
        "restoredFiles": restored_files,
        "safetyBackup": safety["filename"],
    }


# ---------------------------------------------------------------- HTTP 接口


@router.get("/status")
def backup_status(request: Request):
    workspace = _require_local(request)
    settings = _load_settings(workspace)
    directory = _resolve_backup_dir(workspace, settings["targetDir"])
    today = time.strftime("%Y-%m-%d")
    auto_triggered = False
    if settings["autoEnabled"] and not str(settings.get("lastBackupAt") or "").startswith(today):
        try:
            _create_and_store_backup(workspace, note="每日自动全量备份")
            settings = _load_settings(workspace)
            auto_triggered = True
        except Exception:  # noqa: BLE001
            pass
    backups = _list_backup_files(directory)
    total_bytes = sum(b["size"] for b in backups)
    return {
        "settings": settings,
        "effectiveDir": str(directory),
        "workspaceDir": str(workspace.root),
        "backups": backups,
        "totalSize": total_bytes,
        "autoTriggered": auto_triggered,
    }


@router.put("/settings")
def update_backup_settings(request: Request, payload: dict = Body(...)):
    workspace = _require_local(request)
    if not isinstance(payload, dict):
        raise HTTPException(400, "配置格式无效")
    settings = _load_settings(workspace)
    if "autoEnabled" in payload:
        settings["autoEnabled"] = bool(payload["autoEnabled"])
    if "retentionDays" in payload:
        try:
            settings["retentionDays"] = max(1, min(3650, int(payload["retentionDays"])))
        except (TypeError, ValueError):
            raise HTTPException(400, "保留天数无效") from None
    if "maxBackups" in payload:
        try:
            settings["maxBackups"] = max(1, min(500, int(payload["maxBackups"])))
        except (TypeError, ValueError):
            raise HTTPException(400, "最大保留份数无效") from None
    if "targetDir" in payload:
        target_dir = str(payload["targetDir"] or "").strip()
        _resolve_backup_dir(workspace, target_dir)
        settings["targetDir"] = target_dir
    saved = _save_settings(workspace, settings)
    return {"ok": True, "settings": saved, "effectiveDir": str(_resolve_backup_dir(workspace, saved["targetDir"]))}


@router.post("/create")
def create_backup(request: Request, payload: dict = Body(default={})):
    workspace = _require_local(request)
    password = str((payload or {}).get("password") or "")
    note = str((payload or {}).get("note") or "")
    target_dir = str((payload or {}).get("targetDir") or "")
    return _create_and_store_backup(workspace, password=password, note=note, target_dir=target_dir)


@router.get("/download/{filename}")
def download_backup(filename: str, request: Request):
    workspace = _require_local(request)
    if not _SAFE_NAME.fullmatch(filename):
        raise HTTPException(400, "备份文件名无效")
    settings = _load_settings(workspace)
    directory = _resolve_backup_dir(workspace, settings["targetDir"])
    target = directory / filename
    if not target.is_file():
        raise HTTPException(404, "备份文件不存在")
    media = "application/octet-stream" if target.suffix.lower() == ".hbak" else "application/zip"
    return Response(
        content=target.read_bytes(),
        media_type=media,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/verify")
def verify_backup(request: Request, payload: dict = Body(...)):
    workspace = _require_local(request)
    raw, label = _load_backup_bytes(workspace, payload or {})
    password = str((payload or {}).get("password") or "")
    result = verify_backup_bytes(raw, password)
    result["source"] = label
    return result


@router.post("/preview-restore")
def preview_restore(request: Request, payload: dict = Body(...)):
    workspace = _require_local(request)
    raw, label = _load_backup_bytes(workspace, payload or {})
    password = str((payload or {}).get("password") or "")
    verified = verify_backup_bytes(raw, password)
    if not verified["ok"]:
        raise HTTPException(400, verified.get("error") or "；".join(verified.get("issues") or ["备份校验失败"]))
    return {
        "ok": True,
        "source": label,
        "createdAt": verified["createdAt"],
        "workspaceName": verified["workspaceName"],
        "note": verified["note"],
        "encrypted": verified["encrypted"],
        "diffs": _build_restore_diff(workspace, verified),
    }


@router.post("/restore")
def restore_backup(request: Request, payload: dict = Body(...)):
    workspace = _require_local(request)
    raw, _ = _load_backup_bytes(workspace, payload or {})
    password = str((payload or {}).get("password") or "")
    return apply_full_restore(workspace, raw, password)

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Member-scoped v3 record, attachment and backup repository."""

import base64
import binascii
from contextlib import closing, contextmanager, nullcontext
import contextvars
import hashlib
import json
import math
import os
import re
import sqlite3
import tempfile
import threading
import time
from pathlib import Path

MAX_IMAGE = 24 * 1024 * 1024
MAX_PDF = 20 * 1024 * 1024

BACKUP_KEEP_DAYS = 30        # 每日滚动备份保留天数（每天最多 1 份）
EXPORT_REMIND_DAYS = 7       # 超过多少天没导出 JSON 就提醒用户

ORGANIZER_META_KEY = "organizer"
MAX_ORGANIZER_BYTES = 512 * 1024
_ORGANIZER_KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,63}")
_ORGANIZER_FORBIDDEN = {"__proto__", "constructor", "prototype"}

import health_schema
from health_workspace import Workspace, WorkspaceError, confined_path, workspace_for_db

_db_lock = threading.RLock()
_profile_scope = contextvars.ContextVar("health_profile", default="default")
_active_write = contextvars.ContextVar("health_write", default=None)
_workspace = None


def configure_workspace(ws: Workspace | Path | str | None) -> None:
    """Bind the chosen workspace during startup, before serving any requests."""
    global _workspace
    if isinstance(ws, (str, Path)):
        ws = workspace_for_db(ws)
    _workspace = ws


def current_workspace() -> Workspace | None:
    return _workspace


def require_workspace() -> Workspace:
    ws = current_workspace()
    if ws is None:
        raise WorkspaceError("尚未连接数据，请设置 HEALTH_CONFIG")
    return ws


def db_path() -> Path:
    return require_workspace().member_db_path(_profile_scope.get())


def _default_image_dir(ws: Workspace) -> Path:
    if ws.allow_create:
        return ws.db_path.with_name(ws.db_path.stem + "_files")
    return ws.originals / "files"


def image_dir() -> Path:
    ws = require_workspace()
    if _profile_scope.get() != "default":
        return ws.checked_path(db_path().parent / "files")
    return ws.checked_path(_default_image_dir(ws))


def diet_photo_dir() -> Path:
    """Keep the fallback directory inside the current profile's storage."""
    ws = require_workspace()
    base = ws.root if _profile_scope.get() == "default" else db_path().parent
    return ws.checked_path(base / "diet-photos")


# 报告原件可查看的文件后缀（图片 / PDF / DICOM）。只做清单与打开，不改动文件。
ORIG_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".pdf", ".dcm", ".dicom", ".tif", ".tiff"}
DOCUMENT_EXTS = {".md", ".txt"}
MAX_DOCUMENT = 200_000


def original_dirs():
    ws = require_workspace()
    primary = image_dir()
    if _profile_scope.get() == "default":
        originals = ws.checked_path(ws.originals)
        yield "/api/originals/", originals
        if not primary.is_relative_to(originals):
            yield "/files/", primary
    else:
        yield "/api/originals/", primary
    yield "/files/", diet_photo_dir()


def list_originals():
    """List the current member's originals and expose only scoped file URLs."""
    out = []
    seen = set()
    for url, base in original_dirs():
        files = base.glob("*") if url == "/files/" else base.rglob("*")
        for path in files:
            rel = path.relative_to(base).as_posix()
            if path.suffix.lower() not in ORIG_EXTS or confined_path(base, rel) is None:
                continue
            try:
                if not path.is_file() or url + rel in seen:
                    continue
                st = path.stat()
            except OSError:
                continue
            seen.add(url + rel)
            out.append({"path": _profile_url(url + rel, _profile_scope.get()), "name": path.name,
                        "dir": path.parent.relative_to(base).as_posix() if path.parent != base else "",
                        "size": st.st_size, "mtime": int(st.st_mtime),
                        "ext": path.suffix.lower().lstrip(".")})
    out.sort(key=lambda x: x["mtime"], reverse=True)
    return out


def original_path(relative: str) -> Path | None:
    base = require_workspace().originals if _profile_scope.get() == "default" else image_dir()
    path = confined_path(require_workspace().checked_path(base), relative)
    return path if path and path.suffix.lower() in ORIG_EXTS and path.is_file() else None


def document_dir() -> Path:
    ws = require_workspace()
    path = ws.documents if _profile_scope.get() == "default" else db_path().parent / "private_data"
    return ws.checked_path(path)


def read_document(relative: str) -> str | None:
    path = confined_path(document_dir(), relative)
    if path is None or "_meta" in relative.lower().split("/") or path.suffix.lower() not in DOCUMENT_EXTS:
        return None
    try:
        if path.is_file() and path.stat().st_size <= MAX_DOCUMENT:
            with path.open("rb") as stream:
                data = stream.read(MAX_DOCUMENT + 1)
            if len(data) <= MAX_DOCUMENT:
                return data.decode("utf-8", errors="replace")
    except OSError:
        pass
    return None


# ---------------------------------------------------------------- 数据库

def connect_database(path: Path, *, create: bool = False) -> sqlite3.Connection:
    uri = Path(path).as_uri() + ("?mode=rwc" if create else "?mode=rw")
    c = sqlite3.connect(uri, timeout=10, uri=True)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    return c


def connect():
    return connect_database(db_path())


@contextmanager
def write_transaction():
    """Share one member write transaction across snapshot operations."""
    path = db_path()
    active = _active_write.get()
    if active is not None:
        if active[0] != path:
            raise WorkspaceError("不可在一个事务中写入多个成员")
        yield active[1]
        return
    with _db_lock, closing(connect_database(path)) as c:
        c.execute("BEGIN IMMEDIATE")
        created_files = []
        token = _active_write.set((path, c, created_files))
        try:
            yield c
            c.commit()
        except BaseException:
            for file in created_files:
                try:
                    file.unlink(missing_ok=True)
                except OSError:
                    pass
            c.rollback()
            raise
        finally:
            _active_write.reset(token)


def _sync_rows(c, table, fields, rows, *, key_count=1, strict=False):
    """Replace a snapshot by key, changing only rows with a differing value."""
    columns = [f'"{field}"' for field in fields.split(",")]
    keys, values = columns[:key_count], columns[key_count:]
    desired = {}
    for row in rows:
        key = tuple(row[:key_count])
        if strict and (not key[0] or key in desired):
            raise ValueError("缺少记录 ID 或记录 ID 重复")
        desired[key] = row
    existing = {tuple(row) for row in c.execute(f'SELECT {",".join(keys)} FROM "{table}"')}
    match = " AND ".join(f"{key} IS ?" for key in keys)
    c.executemany(f'DELETE FROM "{table}" WHERE {match}', existing - desired.keys())
    update = ",".join(f"{v}=excluded.{v}" for v in values)
    changed = " OR ".join(f'{v} IS NOT excluded.{v}' for v in values)
    c.executemany(
        f'INSERT INTO "{table}" ({",".join(columns)}) VALUES ({",".join("?" for _ in columns)}) '
        f'ON CONFLICT ({",".join(keys)}) DO UPDATE SET {update} WHERE {changed}',
        desired.values(),
    )
    return existing - desired.keys()


def check_workspace(ws: Workspace) -> None:
    """Check every registered database before making any startup changes."""
    main = ws.member_db_path()
    if not main.exists() or main.stat().st_size == 0:
        return
    with closing(sqlite3.connect(main.as_uri() + "?mode=ro", uri=True)) as c:
        health_schema.require_current(c)
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='members'").fetchone():
            return
        ids = [row[0] for row in c.execute("SELECT id FROM members WHERE id != 'default'")]
    for pid in ids:
        member = ws.member_db_path(pid)
        if not member.is_file():
            raise health_schema.SchemaError("已登记的成员库缺失，请检查备份与配置。")
        with closing(sqlite3.connect(member.as_uri() + "?mode=ro", uri=True)) as c:
            health_schema.require_current(c)


def init_db(*, database: Path | None = None):
    """Initialize the scoped database or a caller-owned temporary database."""
    path = db_path() if database is None else Path(database).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    with _db_lock, closing(connect_database(path, create=True)) as c, c:
        c.execute("BEGIN IMMEDIATE")
        if health_schema.is_empty(c):
            health_schema.initialize(c)
        else:
            health_schema.require_current(c)
    if database is None:
        image_dir().mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------- 自动备份

def _backup_dir() -> Path:
    ws = require_workspace()
    pid = _profile_scope.get()
    if pid == "default":
        return ws.checked_path(ws.backups)
    path = db_path().parent / "backups" if ws.allow_create else ws.backups / pid
    return ws.checked_path(path)


_BACKUP_NAME = re.compile(r"^health-(\d{4}-\d{2}-\d{2})\.db$")


def backup_db(force=False):
    """把当前库快照到配置的备份目录，返回路径或 None。

    * 用 SQLite 官方 backup API：WAL 模式下也能拿到一致快照，不是裸文件拷贝；
    * 每天只留 1 份：当天已有且非 force 时直接跳过（幂等，重复启动不重复生成）；
    * 没库（如全新环境）时什么也不做。
    """
    path = db_path()
    if not path.is_file():
        return None
    bdir = _backup_dir()
    with _db_lock:
        dest = require_workspace().checked_path(bdir / f"health-{time.strftime('%Y-%m-%d')}.db")
        if dest.exists() and not force:
            return None
        bdir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="backup-", dir=bdir) as staging:
            tmp = Path(staging) / dest.name
            with closing(connect_database(path)) as src, closing(connect_database(tmp, create=True)) as dst:
                src.backup(dst)
            os.replace(tmp, dest)
    return dest


def prune_backups(keep=BACKUP_KEEP_DAYS):
    """只保留最近 keep 份每日备份，更旧的删除；返回被删文件名列表。"""
    bdir = _backup_dir()
    if not bdir.is_dir():
        return []
    files = []
    for p in bdir.glob("health-*.db"):
        m = _BACKUP_NAME.match(p.name)
        if m:
            files.append((m.group(1), p))
    files.sort(key=lambda x: x[0], reverse=True)
    removed = []
    for _, p in files[keep:]:
        try:
            p.unlink()
            removed.append(p.name)
        except OSError:
            pass
    return removed


def set_meta(k, v):
    with write_transaction() as c:
        c.execute("INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, str(v)))


def get_meta(k, default=None):
    active = _active_write.get()
    connection = nullcontext(active[1]) if active is not None and active[0] == db_path() else closing(connect())
    with connection as c:
        row = c.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return row["v"] if row else default


_UNSET = object()


def export_status(last_raw=_UNSET):
    """上次导出时间与是否需要提醒。lastExportAt 存纪元秒。"""
    raw = get_meta("lastExportAt") if last_raw is _UNSET else last_raw
    try:
        last = int(raw) if raw not in (None, "") else None
    except (TypeError, ValueError):
        last = None
    now = int(time.time())
    days = None if last is None else (now - last) / 86400.0
    due = last is None or days >= EXPORT_REMIND_DAYS
    return {
        "lastExportAt": last,
        "daysSince": None if days is None else round(days, 1),
        "due": due,
    }


def export_reminder_text(st):
    if st["lastExportAt"] is None:
        return "还没导出过 JSON 备份，建议在页面点「导出」另存一份到别处"
    return f"距上次导出已 {st['daysSince']} 天，建议重新导出 JSON 备份"


def run_housekeeping(verbose=True):
    """启动时跑一次：当日备份 + 清理过期 + 导出提醒。幂等，可重复调用。

    备份/清理出错只打印告警，不阻断服务启动（数据安全功能不能反过来让服务起不来）。
    """
    made = None
    removed = []
    error = None
    try:
        made = backup_db()
        removed = prune_backups()
    except Exception as e:
        error = str(e)
        if verbose:
            print(f"  备份   失败：{e}（不影响数据读写）")
    st = export_status()
    if verbose:
        if made:
            print(f"  备份   已生成 {made.name}")
        elif not error:
            print(f"  备份   今日已有备份，跳过（保留最近 {BACKUP_KEEP_DAYS} 天）")
        if removed:
            print(f"  清理   删除过期备份 {len(removed)} 份")
        if st["due"]:
            print("  提醒   " + export_reminder_text(st))
    return {"backup": str(made) if made else None, "pruned": removed,
            "export": st, "error": error}


def _num(v):
    return None if v is None or v == "" else float(v)


def get_all(*, database: Path | None = None, profile_links: bool = True, connection=None):
    """Read the selected member, or a caller-owned temporary import database."""
    if connection is None:
        active = _active_write.get()
        if active is not None and database is None and active[0] == db_path():
            connection = active[1]
    if connection is None:
        connection = connect() if database is None else connect_database(Path(database).resolve())
        close, transaction = closing(connection), connection
    else:
        close = nullcontext(connection)
        transaction = nullcontext() if connection.in_transaction else connection
    with close as c, transaction:
        if not c.in_transaction:
            c.execute("BEGIN")
        labs = _read_labs(c)
        reports = [dict(r) for r in c.execute(
            "SELECT id,date,title,panel,specimen,hospital,note,file,"
            "created_at AS createdAt FROM reports ORDER BY date")]
        weights = [dict(r) for r in c.execute(
            "SELECT id,date,kg,tag,waist,note,"
            "body_fat AS bodyFat,muscle,bmi,visceral_fat AS visceralFat,bmr,bone "
            "FROM weights ORDER BY date")]
        body = [dict(r) for r in c.execute(
            "SELECT id,date,chest,waist,hip,note,created_at AS createdAt FROM body ORDER BY date")]
        done = {r["k"]: bool(r["v"]) for r in c.execute("SELECT k,v FROM todo")}
        allergies = [dict(r) for r in c.execute(
            "SELECT id,name,category,severity,reaction,note,created_at AS createdAt "
            "FROM allergy ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 "
            "WHEN 'mild' THEN 2 ELSE 3 END, name")]
        family_history = [dict(r) for r in c.execute(
            "SELECT id,relation,condition,note,created_at AS createdAt "
            "FROM family_history ORDER BY relation, condition")]
        surgeries = [dict(r) for r in c.execute(
            "SELECT id,date,name,hospital,note,created_at AS createdAt FROM surgery ORDER BY date DESC")]
        visits = [dict(r) for r in c.execute(
            "SELECT id,date,visit_type AS visitType,department,hospital,doctor,chief,"
            "diagnosis,summary,report_id AS reportId,note,created_at AS createdAt,"
            "COALESCE(revision,0) AS revision "
            "FROM visit ORDER BY date DESC, created_at DESC")]
        vr_map = {}
        for r in c.execute("SELECT visit_id, report_id FROM visit_reports ORDER BY created_at, report_id"):
            rid = _s(r["report_id"]).strip()
            if rid:
                vr_map.setdefault(r["visit_id"], []).append(rid)
        for v in visits:
            rids = list(vr_map.get(v["id"], []))
            v["reportIds"] = rids
            v["reportId"] = rids[0] if rids else ""
        medications = [dict(r) for r in c.execute(
            "SELECT id,name,dose,frequency,route,start_date AS startDate,"
            "end_date AS endDate,purpose,status,note,visit_id AS visitId,created_at AS createdAt,"
            "COALESCE(info_date,'') AS infoDate,COALESCE(source_ref,'') AS sourceRef,"
            "COALESCE(to_verify,'') AS toVerify "
            "FROM medication ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, "
            "start_date DESC, name")]
        vitals = [dict(r) for r in c.execute(
            "SELECT id,date,systolic,diastolic,pulse,temperature,spo2,glucose,"
            "COALESCE(glucose_tag,'') AS glucoseTag,note,created_at AS createdAt "
            "FROM vitals ORDER BY date DESC, created_at DESC")]
        symptoms = [dict(r) for r in c.execute(
            "SELECT id,date,part,severity,\"trigger\",note,created_at AS createdAt "
            "FROM symptom ORDER BY date DESC, created_at DESC")]
        diet_days = [dict(r) for r in c.execute(
            "SELECT id,date,morning_weight AS morningWeight,weight_note AS weightNote,"
            "waist,sleep,hunger,ankle,breakfast,lunch,dinner,snack,"
            "kcal_center AS kcalCenter,kcal_low AS kcalLow,kcal_high AS kcalHigh,budget,"
            "completeness,summary,note,photo,meal,nutrition,created_at AS createdAt "
            "FROM diet_day ORDER BY date DESC, created_at DESC")]
        diet_weeks = [dict(r) for r in c.execute(
            "SELECT id,week_start AS weekStart,week_end AS weekEnd,review_date AS reviewDate,"
            "weight_days AS weightDays,weight_avg AS weightAvg,weight_prev_avg AS weightPrevAvg,"
            "waist,complete_days AS completeDays,kcal_center AS kcalCenter,"
            "kcal_low AS kcalLow,kcal_high AS kcalHigh,ankle,energy,"
            "observe_miss AS observeMiss,observe_habit AS observeHabit,"
            "observe_diff AS observeDiff,next_focus AS nextFocus,adjust,note,"
            "created_at AS createdAt FROM diet_week ORDER BY week_start DESC")]
        sleep_logs = [dict(r) for r in c.execute(
            "SELECT id,date,hours,minutes,score,bedtime,wake,note,"
            "COALESCE(source,'') AS source,created_at AS createdAt "
            "FROM sleep_log ORDER BY date DESC, created_at DESC")]
        issue_status = {r["id"]: {"status": _s(r["status"]), "note": _s(r["note"]),
                                  "updatedAt": int(r["updated_at"] or 0)}
                        for r in c.execute("SELECT id,status,note,updated_at FROM issue_status")}
        todo_items = [dict(r) for r in c.execute(
            "SELECT id,text,group_name AS groupName,meta,flag,created_at AS createdAt,"
            "COALESCE(due_date,'') AS dueDate,COALESCE(follow_type,'') AS followType,"
            "COALESCE(visit_id,'') AS visitId "
            "FROM todo_item ORDER BY created_at, id")]
        profile_overrides = {r["k"]: _s(r["v"]) for r in c.execute(
            "SELECT k,v FROM profile_override")}
        meta_rows = {r["k"]: r["v"] for r in c.execute(
            "SELECT k, v FROM meta WHERE k IN ('savedAt', 'lastExportAt', ?)",
            (ORGANIZER_META_KEY,))}
        organizer = _organizer_from_meta(meta_rows.get(ORGANIZER_META_KEY))
        saved_at = int(meta_rows["savedAt"]) if meta_rows.get("savedAt") not in (None, "") else None
        last_export_raw = meta_rows.get("lastExportAt")
        prefix = health_schema.VITAL_TIME_PREFIX
        vital_times = {}
        for row in c.execute("SELECT k,v FROM meta WHERE substr(k,1,?)=?",
                             (len(prefix), prefix)):
            vital_times[row[0][len(prefix):]] = row[1]
        for vital in vitals:
            vital["measuredTime"] = _s(vital_times.get(vital["id"]))
    pid = _profile_scope.get()
    if database is None and profile_links and pid != "default":
        for report in reports:
            report["file"] = _scoped_attachment_url(report.get("file"), pid)
        for day in diet_days:
            day["photo"] = _scoped_diet_photo(day.get("photo"), pid)
    return {"labs": labs, "reports": reports, "weights": weights,
            "profileOverrides": profile_overrides,
            "body": body, "done": done, "savedAt": saved_at,
            "allergies": allergies, "familyHistory": family_history, "surgeries": surgeries,
            "visits": visits, "medications": medications, "vitals": vitals,
            "symptoms": symptoms, "dietDays": diet_days, "dietWeeks": diet_weeks,
            "sleepLogs": sleep_logs,
            "issueStatus": issue_status, "todoItems": todo_items,
            "organizer": organizer,
            # 上次导出状态：前端据此在首页提示「未备份」，不额外发通知
            "export": export_status(last_export_raw)}


def _s(v):
    return "" if v is None else str(v)


def _valid_visit(c, visit_id):
    value = _s(visit_id).strip()
    return value if value and c.execute("SELECT 1 FROM visit WHERE id=?", (value,)).fetchone() else ""


def _replace_visits(c, rows):
    current = {row["id"]: row for row in c.execute("SELECT * FROM visit")}
    links = {}
    for row in c.execute("SELECT * FROM visit_reports ORDER BY created_at,report_id"):
        links.setdefault(row["visit_id"], []).append(row)
    report_ids = {row[0] for row in c.execute("SELECT id FROM reports")}
    fields = "date,visit_type,department,hospital,doctor,chief,diagnosis,summary,note,created_at"
    prepared, relationships = [], []
    for i, row in enumerate(rows):
        vid = _s(row.get("id")) or f"vis-{i}"
        previous = current.get(vid)
        previous_links = links.get(vid, [])
        old_ids = [link["report_id"] for link in previous_links]
        if "reportIds" in row:
            proposed = row["reportIds"] or []
            if not isinstance(proposed, list):
                raise ValueError("reportIds 需要数组")
        elif "reportId" in row:
            primary = _s(row["reportId"]).strip()
            proposed = [primary, *old_ids[1:]] if primary else []
        else:
            proposed = old_ids
        ids = list(dict.fromkeys(_s(rid).strip() for rid in proposed))
        ids = [rid for rid in ids if rid in report_ids]
        values = tuple(_s(row.get(key)) for key in
                       ("date", "visitType", "department", "hospital", "doctor", "chief", "diagnosis", "summary", "note"))
        created = int(row.get("createdAt", previous["created_at"] if previous else 0) or 0)
        values += (created,)
        revision = 0
        if previous is not None:
            prior = tuple(previous[field] for field in fields.split(","))
            revision = int(previous["revision"] or 0) + int(prior != values or old_ids != ids)
        elif row.get("revision") is not None:
            revision = max(0, int(row["revision"]))
        prepared.append((vid, *values, ids[0] if ids else "", revision))
        if old_ids == ids:
            relationships.extend(tuple(link) for link in previous_links)
        else:
            relationships.extend((vid, rid, created + idx) for idx, rid in enumerate(ids))
    _sync_rows(c, "visit", f"id,{fields},report_id,revision", prepared, strict=True)
    _sync_rows(c, "visit_reports", "visit_id,report_id,created_at", relationships, key_count=2)


def replace_history(data):
    """按需替换结构化病史/就医表：只处理请求体里出现的键，避免局部更新误清空。调用方保证 data 是 dict。返回各表写入条数。

    涉及：allergy / family_history / surgery / visit / medication。
    """
    counts = {}
    with write_transaction() as c:
        if "allergies" in data:
            rows = data.get("allergies") or []
            _sync_rows(c, "allergy",
                       "id,name,category,severity,reaction,note,created_at",
                [(_s(r.get("id")) or f"alg-{i}", _s(r.get("name")).strip(),
                  _s(r.get("category")), _s(r.get("severity")), _s(r.get("reaction")),
                  _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["allergies"] = len(rows)
        if "familyHistory" in data:
            rows = data.get("familyHistory") or []
            _sync_rows(c, "family_history",
                       "id,relation,condition,note,created_at",
                [(_s(r.get("id")) or f"fam-{i}", _s(r.get("relation")), _s(r.get("condition")),
                  _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["familyHistory"] = len(rows)
        if "surgeries" in data:
            rows = data.get("surgeries") or []
            _sync_rows(c, "surgery",
                       "id,date,name,hospital,note,created_at",
                [(_s(r.get("id")) or f"sur-{i}", _s(r.get("date")), _s(r.get("name")),
                  _s(r.get("hospital")), _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["surgeries"] = len(rows)
        if "visits" in data:
            rows = data.get("visits") or []
            _replace_visits(c, rows)
            counts["visits"] = len(rows)
        if "medications" in data:
            rows = data.get("medications") or []
            _sync_rows(c, "medication",
                       "id,name,dose,frequency,route,start_date,end_date,purpose,status,note,visit_id,created_at,info_date,source_ref,to_verify",
                [(_s(r.get("id")) or f"med-{i}", _s(r.get("name")).strip(), _s(r.get("dose")),
                  _s(r.get("frequency")), _s(r.get("route")), _s(r.get("startDate")),
                  _s(r.get("endDate")), _s(r.get("purpose")), _s(r.get("status")) or "active",
                  _s(r.get("note")), _valid_visit(c, r.get("visitId")), int(r.get("createdAt") or 0),
                  _s(r.get("infoDate")), _s(r.get("sourceRef")), _s(r.get("toVerify")))
                 for i, r in enumerate(rows)])
            counts["medications"] = len(rows)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return counts


_LAB_FIELDS = "id,date,category,name,value,unit,low,high,source,note,report_id,qualitative,flag"
_LAB_PUBLIC_FIELDS = {
    "id", "date", "category", "name", "value", "unit", "low", "high", "source", "note",
    "reportId", "qualitative", "flag", "comparator", "observedAt", "timePrecision",
    "context", "metricId", "sourceId", "batchId", "rawValue",
}


def _read_labs(c):
    base = ("l.id,l.date,l.category,l.name,o.value AS value,l.unit,l.low,l.high,"
            "l.source,l.note,COALESCE(r.id,'') AS reportId,COALESCE(l.qualitative,'') AS qualitative,"
            "COALESCE(l.flag,'') AS flag")
    out = []
    for row in c.execute(f"""
        SELECT {base}, o.comparator,o.observed_at AS observedAt,o.time_precision AS timePrecision,
          o.metric_id AS metricId,o.source_id AS sourceId,COALESCE(o.batch_id,'') AS batchId,
          o.context_json AS context,o.raw_value_json AS rawValue,l.extensions_json
        FROM labs l JOIN health_observation o ON o.origin_table='labs' AND o.origin_id=l.id
        LEFT JOIN reports r ON r.id=l.report_id
        ORDER BY l.date,l.id
    """):
        item = dict(row)
        extensions = json.loads(item.pop("extensions_json"))
        item["context"] = json.loads(item["context"])
        item["rawValue"] = json.loads(item["rawValue"])
        out.append({**extensions, **item})
    return out


def _lab_base(row, number):
    return (row["id"], row["date"], row["category"], row["name"], number if number is not None else 0.0,
            row["unit"], _num(row.get("low")), _num(row.get("high")), row.get("source") or "",
            row.get("note") or "", row.get("reportId") or "", row.get("qualitative") or "", row.get("flag") or "")


def _json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def replace_labs(rows):
    with write_transaction() as c:
        stored = {r["id"]: dict(r) for r in c.execute("SELECT * FROM labs")}
        public = {r["id"]: r for r in _read_labs(c)}
        prepared = []
        for row in rows:
            rid = row["id"]
            number = _num(row.get("value"))
            if number is not None and not math.isfinite(number):
                raise ValueError("检验数值必须有限")
            values = _lab_base(row, number)
            old = stored.get(rid, {})
            before = public.get(rid, {})
            attrs = (
                ("comparator", "comparator"), ("observedAt", "observed_at"),
                ("timePrecision", "time_precision"), ("metricId", "metric_id"),
                ("sourceId", "source_id"), ("batchId", "batch_id"),
            )
            extra = {col: _s(row[key]) if key in row and row[key] != before.get(key)
                     else old.get(col, "") for key, col in attrs}
            if extra["comparator"] not in health_schema.COMPARATORS:
                raise ValueError("无效检验比较符")
            extra["context_json"] = (_json_text(row["context"]) if "context" in row
                                     else old.get("context_json", "null"))
            extra["result_kind"] = ("number" if number is not None
                                    else "qualitative" if row.get("qualitative") else "missing")
            unchanged_result = (before and number == before["value"]
                                and values[11] == before["qualitative"])
            if unchanged_result and row.get("rawValue", before["rawValue"]) == before["rawValue"]:
                extra["result_kind"] = old["result_kind"]
                extra["raw_value_json"] = old["raw_value_json"]
            else:
                raw = row.get("rawValue", row.get("value"))
                if before and not unchanged_result and raw == before["rawValue"]:
                    raw = row.get("value")
                extra["raw_value_json"] = _json_text(raw)
            extensions = json.loads(old.get("extensions_json", "{}"))
            extensions.update({key: value for key, value in row.items() if key not in _LAB_PUBLIC_FIELDS})
            extra["extensions_json"] = _json_text(extensions)
            values += tuple(extra[col] for col in health_schema.LAB_COLUMNS)
            prepared.append(values)
        fields = _LAB_FIELDS + "," + ",".join(health_schema.LAB_COLUMNS)
        _sync_rows(c, "labs", fields, prepared, strict=True)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


# ---------------------------------------------------------------- 报告图片

DATA_URL = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,(.+)$", re.S)
PDF_DATA_URL = re.compile(r"^data:application/pdf;base64,(.*)$", re.S)
FILE_URL = re.compile(r"^/files/([^/?#\\]+)(?:\?profile=[A-Za-z0-9_-]+)?$")


def _profile_url(path: str, pid: str) -> str:
    return path if pid == "default" else f"{path}?profile={pid}"


def _scoped_attachment_url(value, pid):
    match = FILE_URL.fullmatch(value) if isinstance(value, str) else None
    return _profile_url("/files/" + match.group(1), pid) if match else value


def _scoped_diet_photo(value, pid):
    if isinstance(value, str) and value.lstrip().startswith("{"):
        try:
            meals = json.loads(value)
        except ValueError:
            return value
        if isinstance(meals, dict):
            return json.dumps({key: _scoped_attachment_url(url, pid) for key, url in meals.items()}, ensure_ascii=False)
    return _scoped_attachment_url(value, pid)


def _attachment_candidate(directory: Path, name: str) -> Path | None:
    if any(ch in name for ch in "/?#") or Path(name).suffix.lower() not in ORIG_EXTS:
        return None
    return confined_path(directory, name)


def attachment_path(name: str) -> Path | None:
    """Resolve an attachment using the current member's primary and fallback storage."""
    for directory in (image_dir(), diet_photo_dir()):
        path = _attachment_candidate(directory, name)
        if path is not None and path.is_file():
            return path
    return None


def _decode_pdf(data_url):
    match = PDF_DATA_URL.match(data_url or "")
    if not match:
        return None
    try:
        raw = base64.b64decode(match.group(1), validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("PDF 附件编码无效") from None
    if len(raw) > MAX_PDF:
        raise ValueError("PDF 附件过大")
    if not raw.startswith(b"%PDF-") or not raw.rstrip(b" \t\r\n").endswith(b"%%EOF"):
        raise ValueError("PDF 附件格式无效")
    return raw


def _store_file(data_url, *, report_id=None, allow_pdf=False):
    """Store immutable originals. Removing a reference retains the original file."""
    m = DATA_URL.match(data_url or "")
    raw = None
    if m:
        ext = "png" if m.group(1) == "png" else ("webp" if m.group(1) == "webp" else "jpg")
        raw = base64.b64decode(m.group(2), validate=True)
        if len(raw) > MAX_IMAGE:
            raise ValueError("附件过大")
    elif allow_pdf and PDF_DATA_URL.match(data_url or ""):
        raw = _decode_pdf(data_url)
        ext = "pdf"
    else:
        return ""
    name = f"original-{hashlib.sha256(raw).hexdigest()}.{ext}"
    if isinstance(report_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,120}", report_id):
        legacy_name = f"{report_id}.{ext}"
        existing = attachment_path(legacy_name)
        if existing is None or existing.read_bytes() == raw:
            name = legacy_name
    url = "/files/" + name
    if attachment_path(name):
        return url
    failure = None
    for directory in (image_dir(), diet_photo_dir()):
        path = _attachment_candidate(directory, name)
        if path is None:
            continue
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="original-", dir=path.parent) as staging:
                tmp = Path(staging) / name
                tmp.write_bytes(raw)
                os.replace(tmp, path)
        except OSError as error:
            failure = error
            continue
        _active_write.get()[2].append(path)
        return url
    raise OSError("无法保存成员附件") from failure


def replace_reports(rows):
    with write_transaction() as c:
        prepared = []
        for r in rows:
            f = r.get("file") or ""
            if DATA_URL.match(f) or PDF_DATA_URL.match(f):
                new = _store_file(f, report_id=r["id"], allow_pdf=True)
            elif FILE_URL.match(f):
                new = "/files/" + FILE_URL.match(f).group(1)
            else:
                new = ""
            prepared.append((r["id"], r["date"], r["title"], r.get("panel") or "",
                             r.get("specimen") or "", r.get("hospital") or "",
                             r.get("note") or "", new, int(r.get("createdAt") or 0)))
        _sync_rows(c, "reports", "id,date,title,panel,specimen,hospital,note,file,created_at",
                   prepared, strict=True)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return [_scoped_attachment_url(p[7], _profile_scope.get()) for p in prepared]


def replace_state(weights, done, body=None):
    with write_transaction() as c:
        _sync_rows(c, "weights",
                   "id,date,kg,tag,waist,note,body_fat,muscle,bmi,visceral_fat,bmr,bone",
            [(w.get("id") or f"w-{i}", w.get("date") or "", _num(w.get("kg")),
              w.get("tag") or "", _num(w.get("waist")), w.get("note") or "",
              _num(w.get("bodyFat")), _num(w.get("muscle")), _num(w.get("bmi")),
              _num(w.get("visceralFat")), _num(w.get("bmr")), _num(w.get("bone")))
             for i, w in enumerate(weights or [])])
        if body is not None:
            _sync_rows(c, "body",
                       "id,date,chest,waist,hip,note,created_at",
                [(b.get("id") or f"b-{i}", b.get("date") or "",
                  _num(b.get("chest")), _num(b.get("waist")), _num(b.get("hip")),
                  b.get("note") or "", int(b.get("createdAt") or 0) or int(time.time() * 1000))
                 for i, b in enumerate(body or [])])
        _sync_rows(c, "todo", "k,v", [(k, 1 if v else 0) for k, v in (done or {}).items()])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_issue_status(data):
    """整表替换「健康问题状态覆盖」（事务内，绝不 DROP 用户其他数据）。

    接受两种形状：{issueId: {status, note, updatedAt}} 或 [{id,status,note,updatedAt}]。
    空 status 且空 note 视为「恢复默认」，不写入。返回写入条数。
    """
    if isinstance(data, dict) and "issueStatus" in data:
        data = data.get("issueStatus") or {}
    rows = []
    if isinstance(data, dict):
        for k, v in data.items():
            if not isinstance(v, dict):
                continue
            status = _s(v.get("status")).strip()
            note = _s(v.get("note")).strip()
            if not status and not note:
                continue
            rows.append((_s(k), status, note, int(v.get("updatedAt") or 0)))
    elif isinstance(data, list):
        for i, v in enumerate(data):
            if not isinstance(v, dict):
                continue
            status = _s(v.get("status")).strip()
            note = _s(v.get("note")).strip()
            if not status and not note:
                continue
            rows.append((_s(v.get("id")) or f"iss-{i}", status, note,
                         int(v.get("updatedAt") or 0)))
    with write_transaction() as c:
        _sync_rows(c, "issue_status",
                   "id,status,note,updated_at",
            rows)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return len(rows)


def replace_profile_overrides(data):
    """整表替换「个人基础资料用户覆盖值」（事务内，绝不 DROP 用户其他数据）。

    接受 {k: v} 或 [{k, v}]；v 为空串视为「恢复默认」（不写入，回退静态档案）。返回写入条数。
    """
    if isinstance(data, dict) and "profileOverrides" in data:
        data = data.get("profileOverrides") or {}
    rows = []
    if isinstance(data, dict):
        for k, v in data.items():
            v = _s(v).strip()
            if not v:
                continue
            rows.append((_s(k), v, int(time.time() * 1000)))
    elif isinstance(data, list):
        for i, r in enumerate(data):
            if not isinstance(r, dict):
                continue
            v = _s(r.get("v")).strip()
            if not v:
                continue
            rows.append((_s(r.get("k")) or f"pf-{i}", v, int(time.time() * 1000)))
    with write_transaction() as c:
        previous = {r["k"]: (r["v"], r["updated_at"]) for r in c.execute("SELECT * FROM profile_override")}
        rows = [(key, value, previous[key][1] if key in previous and previous[key][0] == value else updated)
                for key, value, updated in rows]
        _sync_rows(c, "profile_override",
                   "k,v,updated_at",
            rows)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return len(rows)


def _organizer_check(value, *, top=False, depth=0):
    if depth > 64:
        raise ValueError("organizer 嵌套层级过深")
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("organizer 键须为文本")
            if key in _ORGANIZER_FORBIDDEN:
                raise ValueError("organizer 含有不允许的键")
            if top:
                if not _ORGANIZER_KEY.fullmatch(key):
                    raise ValueError("organizer 顶层键格式无效")
            elif len(key) > 128:
                raise ValueError("organizer 键过长")
            _organizer_check(item, top=False, depth=depth + 1)
    elif isinstance(value, list):
        for item in value:
            _organizer_check(item, top=False, depth=depth + 1)
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("organizer 数值必须有限")
    elif value is not None and not isinstance(value, (str, int, bool)):
        raise ValueError("organizer 值格式无效")


def _organizer_json(value):
    if not isinstance(value, dict):
        raise ValueError("organizer 必须是 JSON 对象")
    _organizer_check(value, top=True)
    try:
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                          sort_keys=True, allow_nan=False)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("organizer 无法序列化") from error
    if len(text.encode("utf-8")) > MAX_ORGANIZER_BYTES:
        raise ValueError("organizer 数据过大")
    return text


def _organizer_from_meta(raw):
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        _organizer_check(value, top=True)
    except (TypeError, ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def _offload_organizer_files(data):
    """将 organizer.inbox 中的内联 dataURL（图片/PDF）落盘为成员 /files/ 附件，避免撑爆 organizer 容量并防止原件随元数据泄漏。"""
    if not isinstance(data, dict) or not isinstance(data.get("inbox"), list):
        return data
    changed = False
    out_inbox = []
    for item in data["inbox"]:
        if isinstance(item, dict) and isinstance(item.get("fileData"), str) and item["fileData"].startswith("data:"):
            url = _store_file(item["fileData"], allow_pdf=True)
            if not url:
                raise ValueError("资料箱附件格式不支持或无效")
            new_item = dict(item)
            new_item["fileData"] = url
            out_inbox.append(new_item)
            changed = True
        else:
            out_inbox.append(item)
    if not changed:
        return data
    out = dict(data)
    out["inbox"] = out_inbox
    return out


def replace_organizer(data):
    """整对象替换当前成员的 organizer（事务内），独立保存在 meta JSON。"""
    with write_transaction() as c:
        cleaned = _offload_organizer_files(data)
        text = _organizer_json(cleaned)
        c.execute("INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                  (ORGANIZER_META_KEY, text))
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return json.loads(text)


def patch_organizer(patch):
    """顶层键部分更新：非 null 替换整个顶层值，null 删除该键。"""
    with write_transaction() as c:
        cleaned_patch = _offload_organizer_files(patch)
        _organizer_json(cleaned_patch)
        row = c.execute("SELECT v FROM meta WHERE k=?", (ORGANIZER_META_KEY,)).fetchone()
        current = _organizer_from_meta(row["v"] if row else None)
        for key, value in cleaned_patch.items():
            if value is None:
                current.pop(key, None)
            else:
                current[key] = value
        return replace_organizer(current)


def replace_todo_items(rows):
    """整表替换用户页内新增的复诊待办（事务内）。text 必填，空文本跳过。"""
    cleaned = []
    for i, r in enumerate(rows or []):
        text = _s(r.get("text")).strip()
        if not text:
            continue
        cleaned.append((_s(r.get("id")) or f"td-{i}", text,
                        _s(r.get("groupName") or r.get("group")), _s(r.get("meta")),
                        1 if r.get("flag") else 0,
                        int(r.get("createdAt") or 0) or int(time.time() * 1000),
                        _s(r.get("dueDate")), _s(r.get("followType")), r.get("visitId")))
    with write_transaction() as c:
        _sync_rows(c, "todo_item",
                   "id,text,group_name,meta,flag,created_at,due_date,follow_type,visit_id",
                   [(*row[:-1], _valid_visit(c, row[-1])) for row in cleaned])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return len(cleaned)


def replace_vitals(rows):
    """Replace the supplied vital-sign snapshot by ID."""
    rows = rows or []
    prepared, times = [], {}
    for i, r in enumerate(rows):
        rid = _s(r.get("id")) or f"vit-{i}"
        prepared.append((rid, _s(r.get("date")),
              _num(r.get("systolic")), _num(r.get("diastolic")), _num(r.get("pulse")),
              _num(r.get("temperature")), _num(r.get("spo2")), _num(r.get("glucose")),
              _s(r.get("glucoseTag")), _s(r.get("note")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000)))
        if "measuredTime" in r:
            value = r["measuredTime"]
            if value != "" and not health_schema.valid_vital_time(value):
                raise ValueError("体征测量时间须为 HH:mm")
            times[rid] = value
        else:
            times[rid] = None
    prefix = health_schema.VITAL_TIME_PREFIX
    with write_transaction() as c:
        _sync_rows(c, "vitals",
                   "id,date,systolic,diastolic,pulse,temperature,spo2,glucose,glucose_tag,note,created_at",
                   prepared)
        ids = {row[0] for row in prepared}
        stored = {row[0][len(prefix):]: row[0] for row in c.execute(
            "SELECT k FROM meta WHERE substr(k,1,?)=?", (len(prefix), prefix))}
        remove = [(key,) for vital_id, key in stored.items()
                  if vital_id not in ids or times.get(vital_id) == ""]
        upsert = [(prefix + vital_id, times[vital_id])
                  for vital_id in ids if times.get(vital_id)]
        if remove:
            c.executemany("DELETE FROM meta WHERE k=?", remove)
        if upsert:
            c.executemany(
                "INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                upsert)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_symptoms(rows):
    """整表替换症状日记（事务内）。part 必填，severity 1–10 可空。"""
    with write_transaction() as c:
        _sync_rows(c, "symptom",
                   "id,date,part,severity,trigger,note,created_at",
            [(_s(r.get("id")) or f"sym-{i}", _s(r.get("date")), _s(r.get("part")).strip(),
              _num(r.get("severity")), _s(r.get("trigger")), _s(r.get("note")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000))
             for i, r in enumerate(rows or [])])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_diet_days(rows):
    """整表替换减重每日记录（事务内）。数值列可空，空白保持 NULL，不补造 0。
    photo 字段：每餐一张，存为 JSON 对象（mealKey→/files/xx 路径）。
      - 若收到的是 JSON 对象字符串（{"breakfast": <dataURL或/files/..>, ...}），逐餐落盘；
      - 兼容旧版单张：若 photo 是单个 dataURL/文件路径字符串，按原样处理。
    """
    def _persist_one(val):
        """把单张照片值（dataURL 或 /files/ 路径）落成 /files/xx，返回新路径。"""
        v = val or ""
        if PDF_DATA_URL.match(v):
            raise ValueError("PDF 仅支持作为报告附件")
        if DATA_URL.match(v):
            return _store_file(v)
        if FILE_URL.match(v):
            name = FILE_URL.match(v).group(1)
            if Path(name).suffix.lower() == ".pdf":
                raise ValueError("PDF 仅支持作为报告附件")
            return "/files/" + name
        return _s(v)

    def _persist_photo(ph):
        """photo 可能是 JSON 对象（多餐）或单个字符串（旧版）。返回处理后的字符串。"""
        raw = ph
        obj = None
        if isinstance(raw, dict):
            obj = raw
        elif isinstance(raw, str) and raw.strip().startswith("{"):
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    obj = parsed
            except Exception:
                obj = None
        if obj is not None:
            out = {}
            for k, v in obj.items():
                if not v:
                    continue
                out[str(k)] = _persist_one(v)
            return json.dumps(out, ensure_ascii=False) if out else ""
        # 旧版单张
        return _persist_one(raw)

    with write_transaction() as c:
        prepared = []
        for i, r in enumerate(rows or []):
            rid = _s(r.get("id")) or f"dd-{i}"
            new_ph = _persist_photo(r.get("photo") or "")
            prepared.append((rid, _s(r.get("date")),
              _num(r.get("morningWeight")), _s(r.get("weightNote")), _num(r.get("waist")),
              _num(r.get("sleep")), _s(r.get("hunger")), _s(r.get("ankle")),
              _s(r.get("breakfast")), _s(r.get("lunch")), _s(r.get("dinner")), _s(r.get("snack")),
              _num(r.get("kcalCenter")), _num(r.get("kcalLow")), _num(r.get("kcalHigh")),
              _num(r.get("budget")), _s(r.get("completeness")), _s(r.get("summary")),
              _s(r.get("note")), new_ph, _s(r.get("meal")), _s(r.get("nutrition")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000)))
        _sync_rows(c, "diet_day",
            "id,date,morning_weight,weight_note,waist,sleep,"
            "hunger,ankle,breakfast,lunch,dinner,snack,kcal_center,kcal_low,kcal_high,budget,"
            "completeness,summary,note,photo,meal,nutrition,created_at", prepared)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_diet_weeks(rows):
    """整表替换减重每周复盘（事务内）。周均值等由前端按模板口径填写，服务端只存。"""
    with write_transaction() as c:
        _sync_rows(c, "diet_week",
                   "id,week_start,week_end,review_date,weight_days,weight_avg,weight_prev_avg,waist,complete_days,kcal_center,kcal_low,kcal_high,ankle,energy,observe_miss,observe_habit,observe_diff,next_focus,adjust,note,created_at",
            [(_s(r.get("id")) or f"dw-{i}", _s(r.get("weekStart")), _s(r.get("weekEnd")),
              _s(r.get("reviewDate")), _num(r.get("weightDays")), _num(r.get("weightAvg")),
              _num(r.get("weightPrevAvg")), _num(r.get("waist")), _num(r.get("completeDays")),
              _num(r.get("kcalCenter")), _num(r.get("kcalLow")), _num(r.get("kcalHigh")),
              _s(r.get("ankle")), _s(r.get("energy")), _s(r.get("observeMiss")),
              _s(r.get("observeHabit")), _s(r.get("observeDiff")), _s(r.get("nextFocus")),
              _s(r.get("adjust")), _s(r.get("note")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000))
             for i, r in enumerate(rows or [])])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_sleep_logs(rows):
    """整表替换睡眠记录（事务内）。hours 为主口径（小时），minutes/score 可空。
    一行一天：同一 date 的重复由前端导入时就已去重。"""
    with write_transaction() as c:
        _sync_rows(c, "sleep_log",
                   "id,date,hours,minutes,score,bedtime,wake,note,source,created_at",
            [(_s(r.get("id")) or f"sl-{i}", _s(r.get("date")),
              _num(r.get("hours")), _num(r.get("minutes")), _num(r.get("score")),
              _s(r.get("bedtime")), _s(r.get("wake")), _s(r.get("note")), _s(r.get("source")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000))
             for i, r in enumerate(rows or [])])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def iter_snapshot_attachment_refs(snapshot) -> list[str]:
    """统一提取快照中的全部附件引用（报告原件、饮食照片、待整理资料箱原件），避免校验/备份口径漂移。"""
    refs: list[str] = []
    if not isinstance(snapshot, dict):
        return refs
    for report in snapshot.get("reports") or []:
        if isinstance(report, dict):
            value = report.get("file")
            if isinstance(value, str) and value.strip():
                refs.append(value.strip())
    for day in snapshot.get("dietDays") or []:
        if not isinstance(day, dict):
            continue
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
    org = snapshot.get("organizer")
    if isinstance(org, dict) and isinstance(org.get("inbox"), list):
        for item in org["inbox"]:
            if isinstance(item, dict):
                value = item.get("fileData")
                if isinstance(value, str) and value.strip():
                    refs.append(value.strip())
    return refs


def export_payload():
    d = get_all(profile_links=False)
    def portable_file(value):
        m = FILE_URL.match(value) if isinstance(value, str) else None
        p = attachment_path(m.group(1)) if m else None
        if p is None:
            return "" if m else value
        ext = p.suffix.lstrip(".").lower()
        encoded = base64.b64encode(p.read_bytes()).decode()
        if ext == "pdf":
            return "data:application/pdf;base64," + encoded
        mime = "jpeg" if ext in ("jpg", "jpeg") else ext
        return f"data:image/{mime};base64," + encoded

    for report in d["reports"]:
        report["file"] = portable_file(report.get("file") or "")
    for day in d["dietDays"]:
        photo = day.get("photo") or ""
        meals = None
        if photo.lstrip().startswith("{"):
            try:
                meals = json.loads(photo)
            except ValueError:
                pass
        day["photo"] = (_json_text({key: portable_file(value) for key, value in meals.items()})
                        if isinstance(meals, dict) else portable_file(photo))
    org = d.get("organizer")
    if isinstance(org, dict) and isinstance(org.get("inbox"), list):
        org = dict(org)
        next_inbox = []
        for item in org["inbox"]:
            if isinstance(item, dict) and isinstance(item.get("fileData"), str) and item["fileData"].strip():
                next_inbox.append({**item, "fileData": portable_file(item["fileData"])})
            else:
                next_inbox.append(item)
        org["inbox"] = next_inbox
        d["organizer"] = org
    return {
        "format": "health-archive", "version": 2,
        "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "labs": d["labs"], "weights": d["weights"], "body": d["body"],
        "done": d["done"], "reports": d["reports"],
        "allergies": d["allergies"], "familyHistory": d["familyHistory"],
        "surgeries": d["surgeries"], "visits": d["visits"], "medications": d["medications"],
        "vitals": d["vitals"], "symptoms": d["symptoms"],
        "dietDays": d["dietDays"], "dietWeeks": d["dietWeeks"],
        "sleepLogs": d["sleepLogs"],
        "issueStatus": d["issueStatus"], "todoItems": d["todoItems"],
        "profileOverrides": d["profileOverrides"],
        "organizer": d["organizer"],
    }

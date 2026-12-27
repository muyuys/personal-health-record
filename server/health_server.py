#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
本机健康档案服务 —— 页面 + 数据库 + 图片识别，全在本机。

为什么需要它：浏览器 localStorage 只有 5 MB，报告照片一多就撑爆，而且
换个浏览器、清一次站点数据就全没了。SQLite、图片和备份由启动配置指定。

约束（与项目原则一致）：
  * 只监听 127.0.0.1，外部机器访问不到；
  * 默认不联网；AI 问答仅在配置模型后按需发送当前成员的检索记录；
  * 报告图片直接交给配置的多模态模型，结果经预览核对后保存。

启动：双击「启动健康档案.bat」，或 .venv\\Scripts\\python.exe health_server.py
接口：
  GET  /                    页面
  GET  /api/all             {labs, reports, weights, done, savedAt, ... , vitals}
  GET  /api/runtime         公开连接状态和能力
  GET  /api/originals       当前成员的原件清单（图片 / PDF / DICOM）
  PUT  /api/labs            请求体 = 检验记录数组（整表替换，事务内）
  PUT  /api/reports         请求体 = 报告数组（file 可传 dataURL，服务端落盘）
  PUT  /api/state           请求体 = {weights, done}
  PUT  /api/vitals          请求体 = 生命体征记录数组（整表替换，事务内）
  PUT  /api/symptoms        请求体 = 症状日记记录数组（整表替换，事务内）
  PUT  /api/diet-days       请求体 = 减重每日记录数组（整表替换，事务内）
  PUT  /api/diet-weeks      请求体 = 减重每周复盘数组（整表替换，事务内）
  PUT  /api/issue-status    请求体 = {issueId:{status,note}} 问题状态覆盖（整表替换，事务内）
  PUT  /api/todos           请求体 = 用户新增的复诊待办数组（整表替换，事务内）
  GET  /api/export          带图片的 v2 备份（下载）
  POST /api/import          导入 v2 备份（请求体 = JSON）
  GET  /ping                服务与多模态模型配置状态
  POST /ocr                 请求体 = 图片字节，返回文字行
"""

import argparse
import base64
from contextlib import closing
import contextvars
import json
import mimetypes
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

HOST = os.environ.get("HEALTH_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT") or 8765)
MAX_JSON = 32 * 1024 * 1024          # 报告图片走 base64，留足余量
MAX_IMAGE = 24 * 1024 * 1024

ROOT = Path(__file__).resolve().parent.parent
# Old in-process tests explicitly set these before calling init_db().
DB_PATH = IMG_DIR = None

BACKUP_KEEP_DAYS = 30        # 每日滚动备份保留天数（每天最多 1 份）
EXPORT_REMIND_DAYS = 7       # 超过多少天没导出 JSON 就提醒用户

sys.path.insert(0, str(Path(__file__).resolve().parent))
import health_features                            # 多模态报告解析与档案问答
from health_workspace import Workspace, WorkspaceError, confined_path, load_workspace, public_runtime, workspace_for_db

_db_lock = threading.RLock()
_profile_scope = contextvars.ContextVar("health_profile", default="default")
_workspace = None
_workspace_bound = False


def configure_workspace(ws: Workspace | None) -> None:
    """Bind the chosen workspace during startup, before serving any requests."""
    global _workspace, _workspace_bound, DB_PATH, IMG_DIR
    _workspace = ws
    _workspace_bound = True
    DB_PATH = ws.db_path if ws else None
    IMG_DIR = _default_image_dir(ws) if ws else None


def current_workspace() -> Workspace | None:
    if _workspace_bound:
        return _workspace
    return workspace_for_db(DB_PATH) if DB_PATH is not None else None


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
    path = Path(IMG_DIR).absolute() if not _workspace_bound and IMG_DIR is not None else _default_image_dir(ws)
    return ws.checked_path(path)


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
    return c


def connect():
    return connect_database(db_path())


def init_db(*, database: Path | None = None):
    """Initialize the scoped database or a caller-owned temporary database."""
    path = db_path() if database is None else Path(database).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    if database is None:
        image_dir().mkdir(parents=True, exist_ok=True)
    with _db_lock, closing(connect_database(path, create=True)) as c, c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript("""
        CREATE TABLE IF NOT EXISTS labs (
          id TEXT PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL,
          name TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL,
          low REAL, high REAL, source TEXT DEFAULT '', note TEXT DEFAULT '',
          report_id TEXT DEFAULT '', qualitative TEXT DEFAULT '', flag TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_labs_date ON labs(date);
        CREATE INDEX IF NOT EXISTS idx_labs_name ON labs(name);
        CREATE TABLE IF NOT EXISTS reports (
          id TEXT PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL,
          panel TEXT DEFAULT '', specimen TEXT DEFAULT '', hospital TEXT DEFAULT '',
          note TEXT DEFAULT '', file TEXT DEFAULT '', created_at INTEGER
        );
        -- 体重 / 体脂：字段对齐小米体脂秤导出（bfp / smm / bmi / vfl / bmr / bmc）。
        -- 这些身体成分列均可空（普通体重秤只填 kg）；一条记录仍以 kg 为主键值。
        CREATE TABLE IF NOT EXISTS weights (
          id TEXT PRIMARY KEY, date TEXT, kg REAL, tag TEXT, waist REAL, note TEXT,
          body_fat REAL, muscle REAL, bmi REAL, visceral_fat REAL, bmr REAL, bone REAL
        );
        -- 身体围度：胸 / 腰 / 臀，单位 cm。三项都可空（只量其中一项也能记），
        -- 但一条记录至少要有一项，由前端保证。waist 以本表为准，weights.waist 仅为旧字段兼容。
        CREATE TABLE IF NOT EXISTS body (
          id TEXT PRIMARY KEY, date TEXT NOT NULL,
          chest REAL, waist REAL, hip REAL,
          note TEXT DEFAULT '', created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_body_date ON body(date);
        CREATE TABLE IF NOT EXISTS todo (k TEXT PRIMARY KEY, v INTEGER);
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
        -- 过敏史：severity = critical（危急，曾致严重/危及生命的反应）/ high / mild
        CREATE TABLE IF NOT EXISTS allergy (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT DEFAULT '',
          severity TEXT DEFAULT '', reaction TEXT DEFAULT '', note TEXT DEFAULT '',
          created_at INTEGER
        );
        -- 家族史：亲属（relation）+ 疾病/状况（condition）
        CREATE TABLE IF NOT EXISTS family_history (
          id TEXT PRIMARY KEY, relation TEXT DEFAULT '', condition TEXT DEFAULT '',
          note TEXT DEFAULT '', created_at INTEGER
        );
        -- 手术 / 住院史
        CREATE TABLE IF NOT EXISTS surgery (
          id TEXT PRIMARY KEY, date TEXT DEFAULT '', name TEXT DEFAULT '',
          hospital TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER
        );
        -- 就诊实例：一次实际发生的就诊（门诊 / 急诊 / 住院 / 体检）。
        -- report_id 可关联一份报告；诊断/小结/主诉供「就诊摘要」与时间线引用。
        CREATE TABLE IF NOT EXISTS visit (
          id TEXT PRIMARY KEY, date TEXT NOT NULL, visit_type TEXT DEFAULT '',
          department TEXT DEFAULT '', hospital TEXT DEFAULT '', doctor TEXT DEFAULT '',
          chief TEXT DEFAULT '', diagnosis TEXT DEFAULT '', summary TEXT DEFAULT '',
          report_id TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_visit_date ON visit(date);
        -- 用药：剂量 / 频次 / 途径 / 起止日期。status = active（在服）/ stopped（已停）/ unknown（待确认）。
        -- visit_id 可关联到某次就诊（哪次开/停的药）。
        CREATE TABLE IF NOT EXISTS medication (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, dose TEXT DEFAULT '',
          frequency TEXT DEFAULT '', route TEXT DEFAULT '',
          start_date TEXT DEFAULT '', end_date TEXT DEFAULT '',
          purpose TEXT DEFAULT '', status TEXT DEFAULT 'active', note TEXT DEFAULT '',
          visit_id TEXT DEFAULT '', created_at INTEGER,
          -- 信息日期：这条用药信息是何时确认/自述的（可能与开始日期不同）
          info_date TEXT DEFAULT '',
          -- 来源：该记录回溯到的原始档案（病例 md 相对路径 + 行号）
          source_ref TEXT DEFAULT '',
          -- 待核对：仍需向医生/本人确认的事项（浓度、开封日期、是否在用等）
          to_verify TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_medication_name ON medication(name);
        -- 生命体征：血压 / 心率 / 体温 / 血氧 / 血糖，按日记录。各列均可空，
        -- 一条记录至少填一项（由前端保证）。glucose_tag = 空腹 / 餐后2h / 随机，
        -- 仅用于血糖参考区间与异常判断；血压用 systolic/diastolic 成对记录。
        CREATE TABLE IF NOT EXISTS vitals (
          id TEXT PRIMARY KEY, date TEXT NOT NULL,
          systolic REAL, diastolic REAL, pulse REAL, temperature REAL,
          spo2 REAL, glucose REAL, glucose_tag TEXT DEFAULT '',
          note TEXT DEFAULT '', created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_vitals_date ON vitals(date);
        -- 症状日记：按日记录主观不适（头痛、咳嗽等），不为每个病单独建页。
        -- part = 部位 / 主题（筛选维度）；severity = 主观程度 1–10（1 很轻、10 难以忍受）；
        -- trigger = 诱因；note = 备注。三者均可空，但 part 由前端保证必填。
        CREATE TABLE IF NOT EXISTS symptom (
          id TEXT PRIMARY KEY, date TEXT NOT NULL, part TEXT NOT NULL DEFAULT '',
          severity INTEGER, "trigger" TEXT DEFAULT '', note TEXT DEFAULT '',
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_symptom_date ON symptom(date);
        CREATE INDEX IF NOT EXISTS idx_symptom_part ON symptom(part);
        -- 减重每日记录：按日一条，记录晨重 / 腰围 / 睡眠 / 每餐 / 摄入中心与范围 / 完整度。
        -- 所有数值列可空；空白＝未记录，不代表 0（由前端提示，不补造数据）。
        CREATE TABLE IF NOT EXISTS diet_day (
          id TEXT PRIMARY KEY, date TEXT NOT NULL,
          morning_weight REAL, weight_note TEXT DEFAULT '', waist REAL, sleep REAL,
          hunger TEXT DEFAULT '', ankle TEXT DEFAULT '',
          breakfast TEXT DEFAULT '', lunch TEXT DEFAULT '', dinner TEXT DEFAULT '',
          snack TEXT DEFAULT '',
          kcal_center REAL, kcal_low REAL, kcal_high REAL, budget REAL,
          completeness TEXT DEFAULT '', summary TEXT DEFAULT '', note TEXT DEFAULT '',
          photo TEXT DEFAULT '', meal TEXT DEFAULT '', nutrition TEXT DEFAULT '',
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_diet_day_date ON diet_day(date);
        -- 减重每周复盘：按周一条（以周起始日 week_start 为准）。
        CREATE TABLE IF NOT EXISTS diet_week (
          id TEXT PRIMARY KEY, week_start TEXT NOT NULL, week_end TEXT DEFAULT '',
          review_date TEXT DEFAULT '', weight_days INTEGER, weight_avg REAL,
          weight_prev_avg REAL, waist REAL, complete_days INTEGER,
          kcal_center REAL, kcal_low REAL, kcal_high REAL,
          ankle TEXT DEFAULT '', energy TEXT DEFAULT '',
          observe_miss TEXT DEFAULT '', observe_habit TEXT DEFAULT '',
          observe_diff TEXT DEFAULT '', next_focus TEXT DEFAULT '', adjust TEXT DEFAULT '',
          note TEXT DEFAULT '', created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_diet_week_start ON diet_week(week_start);
        -- 睡眠记录：来自小米手环 / App 导出的每日睡眠汇总（一条一天）。
        -- hours = 总睡眠小时（= minutes/60），由导入时换算；score/bedtime/wake 可空。
        CREATE TABLE IF NOT EXISTS sleep_log (
          id TEXT PRIMARY KEY, date TEXT NOT NULL,
          hours REAL, minutes REAL, score INTEGER,
          bedtime TEXT DEFAULT '', wake TEXT DEFAULT '',
          note TEXT DEFAULT '', source TEXT DEFAULT '', created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_sleep_log_date ON sleep_log(date);
        -- 健康问题状态覆盖：只存用户「页内手动修改」的问题状态 / 备注，key = data.js 里的问题 id。
        -- 不改静态档案；渲染时若存在覆盖则覆盖 status，并附「我的备注」。删除行即恢复默认。
        CREATE TABLE IF NOT EXISTS issue_status (
          id TEXT PRIMARY KEY, status TEXT DEFAULT '', note TEXT DEFAULT '',
          updated_at INTEGER
        );
        -- 复诊待办（用户页内新增）：done 勾选仍复用 todo 表（k = 本表 id，v = 0/1），
        -- 与旧的静态待办勾选一致，不改旧机制。text 必填。
        CREATE TABLE IF NOT EXISTS todo_item (
          id TEXT PRIMARY KEY, text TEXT NOT NULL, group_name TEXT DEFAULT '',
          meta TEXT DEFAULT '', flag INTEGER DEFAULT 0, created_at INTEGER,
          due_date TEXT DEFAULT '', follow_type TEXT DEFAULT '', visit_id TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS visit_reports (
          visit_id TEXT NOT NULL,
          report_id TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (visit_id, report_id)
        );
        -- 个人基础资料用户覆盖值：只存用户「页内编辑保存」的字段值，key = data.js 里
        -- ARCHIVE.profile.fields 的 k（如「姓名／称呼」「睡眠与作息」）。渲染时 profileFields()
        -- 优先读用户值，其次回退静态档案；删除行即恢复静态值。不改 data.js 文件本身。
        CREATE TABLE IF NOT EXISTS profile_override (
          k TEXT PRIMARY KEY, v TEXT DEFAULT '', updated_at INTEGER
        );
        """)
        # 增量迁移（幂等）：老库补上定性结果与异常标志两列，绝不 DROP / 清空数据。
        cols = {row[1] for row in c.execute("PRAGMA table_info(labs)")}
        if "qualitative" not in cols:
            c.execute("ALTER TABLE labs ADD COLUMN qualitative TEXT DEFAULT ''")
        tcols = {row[1] for row in c.execute("PRAGMA table_info(todo_item)")}
        if "visit_id" not in tcols:
            c.execute("ALTER TABLE todo_item ADD COLUMN visit_id TEXT DEFAULT ''")
        c.execute(
            "INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at) "
            "SELECT id, TRIM(report_id), COALESCE(created_at, 0) FROM visit "
            "WHERE TRIM(COALESCE(report_id, '')) != ''"
        )
        if "flag" not in cols:
            c.execute("ALTER TABLE labs ADD COLUMN flag TEXT DEFAULT ''")
        # 增量迁移（幂等）：老库的 weights 补上体脂/肌肉量/BMI/内脏脂肪/基础代谢/骨量。
        # 只 ADD COLUMN，绝不 DROP / 清空；新库已在 CREATE TABLE 里带上这些列。
        wcols = {row[1] for row in c.execute("PRAGMA table_info(weights)")}
        for _col in ("body_fat", "muscle", "bmi", "visceral_fat", "bmr", "bone"):
            if _col not in wcols:
                c.execute(f"ALTER TABLE weights ADD COLUMN {_col} REAL")
        # 增量迁移（幂等）：老库的 todo_item 补上到期日（任务 016，供首页到期提醒）。
        # 只 ADD COLUMN，绝不 DROP / 清空；新库已在 CREATE TABLE 里带上该列。
        tcols = {row[1] for row in c.execute("PRAGMA table_info(todo_item)")}
        if "due_date" not in tcols:
            c.execute("ALTER TABLE todo_item ADD COLUMN due_date TEXT DEFAULT ''")
        # 增量迁移（幂等）：老库 todo_item 补上随访类型（任务 025，区分复诊/定期检查/复查化验/其他）。
        # 只 ADD COLUMN，绝不 DROP / 清空；新库已在 CREATE TABLE 里带上该列。空值视为复诊(visit)。
        if "follow_type" not in tcols:
            c.execute("ALTER TABLE todo_item ADD COLUMN follow_type TEXT DEFAULT ''")
        # 增量迁移（幂等）：老库的 medication 补上 信息日期 / 来源 / 待核对 三列。
        # 只 ADD COLUMN，绝不 DROP / 清空；新库已在 CREATE TABLE 里带上这些列。
        mcols = {row[1] for row in c.execute("PRAGMA table_info(medication)")}
        for _col in ("info_date", "source_ref", "to_verify"):
            if _col not in mcols:
                c.execute(f"ALTER TABLE medication ADD COLUMN {_col} TEXT DEFAULT ''")
        # 增量迁移（幂等）：老库的 diet_day 补上 照片 / 餐次 / 营养素 三列（饮食照片 AI 估算）。
        # 只 ADD COLUMN，绝不 DROP / 清空；新库已在 CREATE TABLE 里带上这些列。
        dcols = {row[1] for row in c.execute("PRAGMA table_info(diet_day)")}
        for _col in ("photo", "meal", "nutrition"):
            if _col not in dcols:
                c.execute(f"ALTER TABLE diet_day ADD COLUMN {_col} TEXT DEFAULT ''")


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
    with closing(connect()) as c, c:
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)", (k, str(v)))


def get_meta(k, default=None):
    with closing(connect()) as c, c:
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


def get_all(*, database: Path | None = None, profile_links: bool = True):
    """Read the selected member, or a caller-owned temporary import database."""
    connection = connect() if database is None else connect_database(Path(database).resolve())
    with closing(connection) as c, c:
        c.execute("BEGIN")
        labs = [dict(r) for r in c.execute(
            "SELECT id,date,category,name,"
            "CASE WHEN COALESCE(qualitative,'')<>'' AND COALESCE(value,0)=0 THEN NULL ELSE value END AS value,"
            "unit,low,high,COALESCE(qualitative,'') AS qualitative,COALESCE(flag,'') AS flag,"
            "source,note,report_id AS reportId FROM labs ORDER BY date")]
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
        try:
            visits = [dict(r) for r in c.execute(
                "SELECT id,date,visit_type AS visitType,department,hospital,doctor,chief,"
                "diagnosis,summary,report_id AS reportId,note,created_at AS createdAt,"
                "COALESCE(revision,0) AS revision "
                "FROM visit ORDER BY date DESC, created_at DESC")]
        except sqlite3.OperationalError:
            visits = [dict(r) for r in c.execute(
                "SELECT id,date,visit_type AS visitType,department,hospital,doctor,chief,"
                "diagnosis,summary,report_id AS reportId,note,created_at AS createdAt "
                "FROM visit ORDER BY date DESC, created_at DESC")]
            for v in visits:
                v["revision"] = 0
        vr_map = {}
        try:
            for r in c.execute("SELECT visit_id, report_id FROM visit_reports ORDER BY created_at, report_id"):
                rid = _s(r["report_id"]).strip()
                if rid:
                    vr_map.setdefault(r["visit_id"], []).append(rid)
        except sqlite3.OperationalError:
            pass
        for v in visits:
            rids = list(vr_map.get(v["id"], []))
            legacy_rid = _s(v.get("reportId")).strip()
            if legacy_rid and legacy_rid not in rids:
                rids.insert(0, legacy_rid)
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
        try:
            todo_items = [dict(r) for r in c.execute(
                "SELECT id,text,group_name AS groupName,meta,flag,created_at AS createdAt,"
                "COALESCE(due_date,'') AS dueDate,COALESCE(follow_type,'') AS followType,"
                "COALESCE(visit_id,'') AS visitId "
                "FROM todo_item ORDER BY created_at, id")]
        except sqlite3.OperationalError:
            todo_items = [dict(r) for r in c.execute(
                "SELECT id,text,group_name AS groupName,meta,flag,created_at AS createdAt,"
                "COALESCE(due_date,'') AS dueDate,COALESCE(follow_type,'') AS followType "
                "FROM todo_item ORDER BY created_at, id")]
            for t in todo_items:
                t["visitId"] = ""
        profile_overrides = {r["k"]: _s(r["v"]) for r in c.execute(
            "SELECT k,v FROM profile_override")}
        meta_rows = {r["k"]: r["v"] for r in c.execute(
            "SELECT k, v FROM meta WHERE k IN ('savedAt', 'lastExportAt')")}
        saved_at = int(meta_rows["savedAt"]) if meta_rows.get("savedAt") not in (None, "") else None
        last_export_raw = meta_rows.get("lastExportAt")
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
            # 上次导出状态：前端据此在首页提示「未备份」，不额外发通知
            "export": export_status(last_export_raw)}


def _s(v):
    return "" if v is None else str(v)


def replace_history(data):
    """按需替换结构化病史/就医表：只处理请求体里出现的键，避免旧客户端或
    局部更新误清空。调用方保证 data 是 dict。返回各表写入条数。

    涉及：allergy / family_history / surgery / visit / medication。
    """
    counts = {}
    with _db_lock, closing(connect()) as c, c:
        if "allergies" in data:
            rows = data.get("allergies") or []
            c.execute("DELETE FROM allergy")
            c.executemany(
                "INSERT OR REPLACE INTO allergy (id,name,category,severity,reaction,note,created_at) "
                "VALUES (?,?,?,?,?,?,?)",
                [(_s(r.get("id")) or f"alg-{i}", _s(r.get("name")).strip(),
                  _s(r.get("category")), _s(r.get("severity")), _s(r.get("reaction")),
                  _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["allergies"] = len(rows)
        if "familyHistory" in data:
            rows = data.get("familyHistory") or []
            c.execute("DELETE FROM family_history")
            c.executemany(
                "INSERT OR REPLACE INTO family_history (id,relation,condition,note,created_at) "
                "VALUES (?,?,?,?,?)",
                [(_s(r.get("id")) or f"fam-{i}", _s(r.get("relation")), _s(r.get("condition")),
                  _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["familyHistory"] = len(rows)
        if "surgeries" in data:
            rows = data.get("surgeries") or []
            c.execute("DELETE FROM surgery")
            c.executemany(
                "INSERT OR REPLACE INTO surgery (id,date,name,hospital,note,created_at) "
                "VALUES (?,?,?,?,?,?)",
                [(_s(r.get("id")) or f"sur-{i}", _s(r.get("date")), _s(r.get("name")),
                  _s(r.get("hospital")), _s(r.get("note")), int(r.get("createdAt") or 0))
                 for i, r in enumerate(rows)])
            counts["surgeries"] = len(rows)
        if "visits" in data:
            rows = data.get("visits") or []
            c.execute("DELETE FROM visit")
            c.execute("DELETE FROM visit_reports")
            visit_tuples = []
            vr_tuples = []
            for i, r in enumerate(rows):
                vid = _s(r.get("id")) or f"vis-{i}"
                rids = []
                seen = set()
                for rid in (r.get("reportIds") or []):
                    s = _s(rid).strip()
                    if s and s not in seen:
                        seen.add(s)
                        rids.append(s)
                legacy_rid = _s(r.get("reportId")).strip()
                if legacy_rid and legacy_rid not in seen:
                    rids.insert(0, legacy_rid)
                primary_rid = rids[0] if rids else ""
                created_at = int(r.get("createdAt") or 0)
                visit_tuples.append((
                    vid, _s(r.get("date")), _s(r.get("visitType")),
                    _s(r.get("department")), _s(r.get("hospital")), _s(r.get("doctor")),
                    _s(r.get("chief")), _s(r.get("diagnosis")), _s(r.get("summary")),
                    primary_rid, _s(r.get("note")), created_at
                ))
                for idx, rid in enumerate(rids):
                    vr_tuples.append((vid, rid, created_at + idx))
            c.executemany(
                "INSERT OR REPLACE INTO visit (id,date,visit_type,department,hospital,doctor,"
                "chief,diagnosis,summary,report_id,note,created_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                visit_tuples)
            if vr_tuples:
                c.executemany(
                    "INSERT OR IGNORE INTO visit_reports (visit_id,report_id,created_at) VALUES (?,?,?)",
                    vr_tuples)
            counts["visits"] = len(rows)
        if "medications" in data:
            rows = data.get("medications") or []
            c.execute("DELETE FROM medication")
            c.executemany(
                "INSERT OR REPLACE INTO medication (id,name,dose,frequency,route,start_date,"
                "end_date,purpose,status,note,visit_id,created_at,info_date,source_ref,to_verify) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [(_s(r.get("id")) or f"med-{i}", _s(r.get("name")).strip(), _s(r.get("dose")),
                  _s(r.get("frequency")), _s(r.get("route")), _s(r.get("startDate")),
                  _s(r.get("endDate")), _s(r.get("purpose")), _s(r.get("status")) or "active",
                  _s(r.get("note")), _s(r.get("visitId")), int(r.get("createdAt") or 0),
                  _s(r.get("infoDate")), _s(r.get("sourceRef")), _s(r.get("toVerify")))
                 for i, r in enumerate(rows)])
            counts["medications"] = len(rows)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return counts


def replace_labs(rows):
    def _value(r):
        # 定性结果没有数值：用 0.0 作占位以满足 value REAL NOT NULL 的旧约束；
        # 读取时 get_all() 会按 qualitative 把占位还原成 NULL，不会污染趋势。
        v = r.get("value")
        if v is None or v == "":
            return 0.0
        return float(v)

    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM labs")
        c.executemany(
            "INSERT INTO labs (id,date,category,name,value,unit,low,high,source,note,report_id,qualitative,flag) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [(r["id"], r["date"], r["category"], r["name"], _value(r), r["unit"],
              _num(r.get("low")), _num(r.get("high")),
              r.get("source") or "", r.get("note") or "", r.get("reportId") or "",
              (r.get("qualitative") or ""), (r.get("flag") or ""))
             for r in rows])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


# ---------------------------------------------------------------- 报告图片

DATA_URL = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,(.+)$", re.S)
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


def _drop_file(name):
    for directory in (image_dir(), diet_photo_dir()):
        path = _attachment_candidate(directory, name)
        if path is None:
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def _write_bytes_with_fallback(name, raw):
    """Write to the member's primary location, with an in-scope fallback."""
    path = _attachment_candidate(image_dir(), name)
    alt = _attachment_candidate(diet_photo_dir(), name)
    if path is None or alt is None:
        raise ValueError("附件文件名无效")
    try:
        path.write_bytes(raw)
        return path
    except OSError:
        alt.parent.mkdir(parents=True, exist_ok=True)
        alt.write_bytes(raw)
        return alt


def _store_file(report_id, data_url):
    """dataURL 落成文件，返回 /files/xxx.jpg。识别不了就原样返回空串。"""
    m = DATA_URL.match(data_url or "")
    if not m:
        return ""
    ext = "png" if m.group(1) == "png" else ("webp" if m.group(1) == "webp" else "jpg")
    raw = base64.b64decode(m.group(2))
    name = f"{report_id}.{ext}"
    _write_bytes_with_fallback(name, raw)
    return "/files/" + name


def replace_reports(rows):
    with _db_lock, closing(connect()) as c, c:
        old = {r["id"]: r["file"] for r in c.execute("SELECT id,file FROM reports")}
        c.execute("DELETE FROM reports")
        prepared = []
        for r in rows:
            f = r.get("file") or ""
            if DATA_URL.match(f):
                new = _store_file(r["id"], f)
            elif FILE_URL.match(f):
                new = "/files/" + FILE_URL.match(f).group(1)
            else:
                new = ""
            # 换了图或删了图，把旧文件清掉，别在磁盘上越积越多
            prev = old.get(r["id"], "")
            pm = FILE_URL.match(prev or "")
            if pm and ("/files/" + pm.group(1)) != new:
                _drop_file(pm.group(1))
            prepared.append((r["id"], r["date"], r["title"], r.get("panel") or "",
                             r.get("specimen") or "", r.get("hospital") or "",
                             r.get("note") or "", new, int(r.get("createdAt") or 0)))
        c.executemany(
            "INSERT INTO reports (id,date,title,panel,specimen,hospital,note,file,created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?)", prepared)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return [_scoped_attachment_url(p[7], _profile_scope.get()) for p in prepared]


def replace_state(weights, done, body=None):
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM weights")
        c.executemany(
            "INSERT INTO weights (id,date,kg,tag,waist,note,"
            "body_fat,muscle,bmi,visceral_fat,bmr,bone) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [(w.get("id") or f"w-{i}", w.get("date") or "", float(w.get("kg") or 0),
              w.get("tag") or "", _num(w.get("waist")), w.get("note") or "",
              _num(w.get("bodyFat")), _num(w.get("muscle")), _num(w.get("bmi")),
              _num(w.get("visceralFat")), _num(w.get("bmr")), _num(w.get("bone")))
             for i, w in enumerate(weights or [])])
        if body is not None:
            c.execute("DELETE FROM body")
            c.executemany(
                "INSERT OR REPLACE INTO body (id,date,chest,waist,hip,note,created_at) VALUES (?,?,?,?,?,?,?)",
                [(b.get("id") or f"b-{i}", b.get("date") or "",
                  _num(b.get("chest")), _num(b.get("waist")), _num(b.get("hip")),
                  b.get("note") or "", int(b.get("createdAt") or 0) or int(time.time() * 1000))
                 for i, b in enumerate(body or [])])
        c.execute("DELETE FROM todo")
        c.executemany("INSERT INTO todo (k,v) VALUES (?,?)",
                      [(k, 1 if v else 0) for k, v in (done or {}).items()])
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
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM issue_status")
        c.executemany(
            "INSERT OR REPLACE INTO issue_status (id,status,note,updated_at) VALUES (?,?,?,?)",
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
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM profile_override")
        c.executemany(
            "INSERT OR REPLACE INTO profile_override (k,v,updated_at) VALUES (?,?,?)",
            rows)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return len(rows)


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
                        _s(r.get("dueDate")), _s(r.get("followType")),
                        _s(r.get("visitId"))))
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM todo_item")
        c.executemany(
            "INSERT OR REPLACE INTO todo_item (id,text,group_name,meta,flag,created_at,due_date,follow_type,visit_id) "
            "VALUES (?,?,?,?,?,?,?,?,?)", cleaned)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))
    return len(cleaned)


def replace_vitals(rows):
    """整表替换生命体征记录（事务内）。各体征列可空，由前端保证至少一项。"""
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM vitals")
        c.executemany(
            "INSERT OR REPLACE INTO vitals (id,date,systolic,diastolic,pulse,temperature,"
            "spo2,glucose,glucose_tag,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            [(_s(r.get("id")) or f"vit-{i}", _s(r.get("date")),
              _num(r.get("systolic")), _num(r.get("diastolic")), _num(r.get("pulse")),
              _num(r.get("temperature")), _num(r.get("spo2")), _num(r.get("glucose")),
              _s(r.get("glucoseTag")), _s(r.get("note")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000))
             for i, r in enumerate(rows or [])])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_symptoms(rows):
    """整表替换症状日记（事务内）。part 必填，severity 1–10 可空。"""
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM symptom")
        c.executemany(
            "INSERT OR REPLACE INTO symptom (id,date,part,severity,\"trigger\",note,created_at) "
            "VALUES (?,?,?,?,?,?,?)",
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
    将来换用外部存储时，只需把 _store_file 换成外部上传、存外链即可。"""
    def _persist_one(rid, val, idx):
        """把单张照片值（dataURL 或 /files/ 路径）落成 /files/xx，返回新路径。"""
        v = val or ""
        if DATA_URL.match(v):
            return _store_file(f"{rid}-{idx}" if idx is not None else rid, v) or ""
        if FILE_URL.match(v):
            return "/files/" + FILE_URL.match(v).group(1)
        return _s(v)

    def _persist_photo(rid, ph):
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
                out[str(k)] = _persist_one(rid, v, k)
            return json.dumps(out, ensure_ascii=False) if out else ""
        # 旧版单张
        return _persist_one(rid, raw, None)

    def _photo_paths(s):
        """从已存 photo 值里取出所有 /files/ 路径，用于比对清理旧文件。"""
        if not s:
            return []
        obj = None
        if isinstance(s, str) and s.strip().startswith("{"):
            try:
                p = json.loads(s)
                if isinstance(p, dict):
                    obj = p
            except Exception:
                obj = None
        if obj is not None:
            return [("/files/" + FILE_URL.match(v).group(1)) for v in obj.values()
                    if v and FILE_URL.match(v)]
        m = FILE_URL.match(s)
        return [("/files/" + m.group(1))] if m else []

    with _db_lock, closing(connect()) as c, c:
        old = {r["id"]: r["photo"] for r in c.execute("SELECT id,photo FROM diet_day")}
        c.execute("DELETE FROM diet_day")
        prepared = []
        for i, r in enumerate(rows or []):
            rid = _s(r.get("id")) or f"dd-{i}"
            new_ph = _persist_photo(rid, r.get("photo") or "")
            # 换图/删图清理旧文件：旧有新无的路径删掉
            prev_paths = set(_photo_paths(old.get(rid, "")))
            new_paths = set(_photo_paths(new_ph))
            for oldp in prev_paths - new_paths:
                fm = FILE_URL.match(oldp)
                if fm:
                    _drop_file(fm.group(1))
            prepared.append((rid, _s(r.get("date")),
              _num(r.get("morningWeight")), _s(r.get("weightNote")), _num(r.get("waist")),
              _num(r.get("sleep")), _s(r.get("hunger")), _s(r.get("ankle")),
              _s(r.get("breakfast")), _s(r.get("lunch")), _s(r.get("dinner")), _s(r.get("snack")),
              _num(r.get("kcalCenter")), _num(r.get("kcalLow")), _num(r.get("kcalHigh")),
              _num(r.get("budget")), _s(r.get("completeness")), _s(r.get("summary")),
              _s(r.get("note")), new_ph, _s(r.get("meal")), _s(r.get("nutrition")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000)))
        c.executemany(
            "INSERT OR REPLACE INTO diet_day (id,date,morning_weight,weight_note,waist,sleep,"
            "hunger,ankle,breakfast,lunch,dinner,snack,kcal_center,kcal_low,kcal_high,budget,"
            "completeness,summary,note,photo,meal,nutrition,created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", prepared)
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def replace_diet_weeks(rows):
    """整表替换减重每周复盘（事务内）。周均值等由前端按模板口径填写，服务端只存。"""
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM diet_week")
        c.executemany(
            "INSERT OR REPLACE INTO diet_week (id,week_start,week_end,review_date,weight_days,"
            "weight_avg,weight_prev_avg,waist,complete_days,kcal_center,kcal_low,kcal_high,"
            "ankle,energy,observe_miss,observe_habit,observe_diff,next_focus,adjust,note,created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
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
    with _db_lock, closing(connect()) as c, c:
        c.execute("DELETE FROM sleep_log")
        c.executemany(
            "INSERT OR REPLACE INTO sleep_log "
            "(id,date,hours,minutes,score,bedtime,wake,note,source,created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            [(_s(r.get("id")) or f"sl-{i}", _s(r.get("date")),
              _num(r.get("hours")), _num(r.get("minutes")), _num(r.get("score")),
              _s(r.get("bedtime")), _s(r.get("wake")), _s(r.get("note")), _s(r.get("source")),
              int(r.get("createdAt") or 0) or int(time.time() * 1000))
             for i, r in enumerate(rows or [])])
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('savedAt',?)", (str(int(time.time() * 1000)),))


def export_payload():
    d = get_all(profile_links=False)
    for r in d["reports"]:
        m = FILE_URL.match(r.get("file") or "")
        p = attachment_path(m.group(1)) if m else None
        if p:
            ext = p.suffix.lstrip(".").lower()
            mime = "jpeg" if ext in ("jpg", "jpeg") else ext
            r["file"] = f"data:image/{mime};base64," + base64.b64encode(p.read_bytes()).decode()
        else:
            r["file"] = ""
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
    }


# ---------------------------------------------------------------- 静态托管白名单
_STATIC_FILES = {"index.html", "旧版首页.html", "assets/release.json", "docs/HANDOFF.html",
                 "docs/个人健康档案产品与技术规划.html", "docs/使用指南.html", "docs/小米数据表结构.html",
                 "docs/构建说明.html", "docs/架构诊断与重构方案.html"}
_ASSET_EXTS = {".css", ".js", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico", ".woff", ".woff2"}


def _static_allowed(rel: str) -> bool:
    suffix = Path(rel).suffix.lower()
    return (rel in _STATIC_FILES or (rel.startswith("assets/") and suffix in _ASSET_EXTS)
            or (rel.startswith("js/") and suffix == ".js"))


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "HealthServer/2.0"

    # ---- 工具
    def _cors(self):
        origin = self.headers.get("Origin")
        if origin == "http://" + self.headers.get("Host", ""):
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Health-Profile, Authorization")

    def _json(self, obj, code=200):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(raw)

    def _body(self, limit=MAX_JSON):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0:
            return None
        if n > limit:
            return False
        return self.rfile.read(n)

    def _json_body(self):
        raw = self._body()
        if raw is None or raw is False:
            return raw
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    def _file(self, path: Path | None, cache="no-store"):
        try:
            raw = path.read_bytes() if path is not None and path.is_file() else None
        except OSError:
            raw = None
        if raw is None:
            self._json({"ok": False, "error": "文件不存在"}, 404)
            return
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if path.suffix.lower() in (".js", ".css", ".html", ".json"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self._cors()
        self.end_headers()
        self.wfile.write(raw)

    # ---- 路由
    def _local_request(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        try:
            local_host = urlparse("//" + host).hostname in ("127.0.0.1", "localhost", "::1")
        except ValueError:
            local_host = False
        if not local_host or (origin and origin != "http://" + host):
            self.close_connection = True
            self._json({"ok": False, "error": "不允许的来源"}, 403)
            return False
        return True

    def _runtime(self):
        ws = current_workspace()
        ready = False
        if ws is not None and ws.is_connected():
            try:
                ready = health_features.ai_status()["configured"]
            except (OSError, ValueError, KeyError, TypeError):
                pass
        return public_runtime(ws, ai=ready, ocr=ready)

    def _data_request(self, request, method, handler):
        ws = current_workspace()
        if ws is None or not ws.is_connected():
            self.close_connection = True
            self._json({"ok": False, "error": getattr(self.server, "workspace_message", "尚未连接数据，请配置 HEALTH_CONFIG")}, 503)
            return
        p = request.path
        if p == "/api/agent" and method == "POST" and not health_features.agent_authorized(self.headers.get("Authorization", "")):
            self.close_connection = True
            self._json({"ok": False, "error": "无效的 agent 凭证"}, 401)
            return
        pid = self.headers.get("X-Health-Profile") or parse_qs(request.query).get("profile", ["default"])[0]
        try:
            if not health_features.member(pid):
                self.close_connection = True
                self._json({"ok": False, "error": "成员不存在"}, 404)
                return
            with health_features.scope(pid):
                if not db_path().is_file():
                    self.close_connection = True
                    self._json({"ok": False, "error": "成员数据库不可用"}, 503)
                    return
                if not health_features.handle_http(self, p, method, request.query):
                    handler(p)
        except WorkspaceError:
            self.close_connection = True
            self._json({"ok": False, "error": "数据存储不可用"}, 503)
        except Exception:
            self.close_connection = True
            self._json({"ok": False, "error": "操作失败，请检查本机服务或模型配置后重试"}, 502)

    def do_OPTIONS(self):
        if not self._local_request():
            return
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self._local_request():
            return
        request = urlparse(self.path)
        p = request.path
        if p == "/api/runtime":
            self._json(self._runtime())
            return
        if p == "/ping" and not self._runtime()["workspace"]["connected"]:
            self._json({"ok": True, "ready": False})
            return
        if p == "/ping" or p.startswith(("/api/", "/files/")):
            self._data_request(request, "GET", self._get_data)
            return
        rel = unquote(p).lstrip("/") or "index.html"
        self._file(confined_path(ROOT, rel) if _static_allowed(rel) else None, "no-cache")

    def _get_data(self, p):
        if p == "/ping":
            model = health_features.ai_status()
            bdir = _backup_dir()
            try:
                backups = sorted(x.name for x in bdir.glob("health-*.db"))
            except OSError:
                backups = []
            st = export_status()
            self._json({
                "ok": True,
                "engine": model["model"], "local": model["local"],
                "connectionLabel": model["connectionLabel"], "dataNotice": model["dataNotice"],
                "ready": model["configured"], "error": "" if model["configured"] else "尚未配置多模态模型",
                "backups": backups,
                "lastExportAt": st["lastExportAt"], "exportDue": st["due"],
            })
            return
        if p == "/api/all":
            self._json(get_all())
            return
        if p == "/api/export":
            payload = export_payload()
            try:
                set_meta("lastExportAt", int(time.time()))
            except Exception:
                pass
            raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="health-archive.json"')
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self._cors()
            self.end_headers()
            self.wfile.write(raw)
            return
        if p == "/api/originals":
            self._json({"ok": True, "files": list_originals()})
            return
        if p.startswith("/api/originals/"):
            self._file(original_path(unquote(p.removeprefix("/api/originals/"))))
            return
        if p.startswith("/api/documents/"):
            value = read_document(unquote(p.removeprefix("/api/documents/")))
            if value is None:
                self._json({"ok": False, "error": "文件不存在"}, 404)
            else:
                self._json({"text": value})
            return
        if p.startswith("/files/"):
            self._file(attachment_path(unquote(p.removeprefix("/files/"))))
            return
        self._json({"ok": False, "error": "没有这个接口"}, 404)

    def do_PUT(self):
        if self._local_request():
            self._data_request(urlparse(self.path), "PUT", self._put_data)

    def _put_data(self, p):
        data = self._json_body()
        if data is None:
            self._json({"ok": False, "error": "请求体不是 JSON"}, 400)
            return
        if data is False:
            self._json({"ok": False, "error": "请求太大"}, 413)
            return
        try:
            if p == "/api/labs":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_labs(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/reports":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                files = replace_reports(data)
                self._json({"ok": True, "n": len(data), "files": files})
            elif p == "/api/state":
                replace_state(data.get("weights") or [], data.get("done") or {},
                              data.get("body"))
                if "profileOverrides" in data:
                    replace_profile_overrides(data.get("profileOverrides") or {})
                self._json({"ok": True})
            elif p == "/api/history":
                if not isinstance(data, dict):
                    raise ValueError("需要对象")
                counts = replace_history(data)
                self._json({"ok": True, "n": counts})
            elif p == "/api/vitals":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_vitals(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/symptoms":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_symptoms(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/diet-days":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_diet_days(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/diet-weeks":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_diet_weeks(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/sleep-logs":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_sleep_logs(data)
                self._json({"ok": True, "n": len(data)})
            elif p == "/api/issue-status":
                n = replace_issue_status(data)
                self._json({"ok": True, "n": n})
            elif p == "/api/todos":
                if not isinstance(data, list):
                    raise ValueError("需要数组")
                replace_todo_items(data)
                self._json({"ok": True, "n": len(data)})
            else:
                self._json({"ok": False, "error": "没有这个接口"}, 404)
        except (TypeError, ValueError, KeyError, AttributeError):
            self._json({"ok": False, "error": "请求记录格式无效"}, 400)

    def do_POST(self):
        if self._local_request():
            self._data_request(urlparse(self.path), "POST", self._post_data)

    def _post_data(self, p):
        if p == "/api/import":
            data = self._json_body()
            if not isinstance(data, dict):
                self._json({"ok": False, "error": "备份文件读不出来"}, 400)
                return
            try:
                labs = data.get("labs") or []
                reports = data.get("reports") or []
                replace_labs(labs)
                replace_reports(reports)
                replace_state(data.get("weights") or [], data.get("done") or {},
                              data.get("body"))
                if "vitals" in data:
                    replace_vitals(data.get("vitals") or [])
                if "symptoms" in data:
                    replace_symptoms(data.get("symptoms") or [])
                if "dietDays" in data:
                    replace_diet_days(data.get("dietDays") or [])
                if "dietWeeks" in data:
                    replace_diet_weeks(data.get("dietWeeks") or [])
                if "sleepLogs" in data:
                    replace_sleep_logs(data.get("sleepLogs") or [])
                if "issueStatus" in data:
                    replace_issue_status(data.get("issueStatus") or {})
                if "todoItems" in data:
                    replace_todo_items(data.get("todoItems") or [])
                if "profileOverrides" in data:
                    replace_profile_overrides(data.get("profileOverrides") or {})
                hist = {k: data[k] for k in
                        ("allergies", "familyHistory", "surgeries", "visits", "medications")
                        if k in data}
                if hist:
                    replace_history(hist)
                self._json({"ok": True, "labs": len(labs), "reports": len(reports)})
            except (TypeError, ValueError, KeyError, AttributeError):
                self._json({"ok": False, "error": "备份文件格式无效"}, 400)
            return
        self.close_connection = True
        self._json({"ok": False, "error": "没有这个接口"}, 404)

    def log_message(self, fmt, *args):
        # 不写访问日志：路径里可能有指标名 / 报告名
        pass


def main(argv):
    parser = argparse.ArgumentParser(description="健康档案本机服务")
    parser.add_argument("-p", "--port", type=int, default=PORT)
    parser.add_argument("-d", "--db", help="显式指定隔离测试数据库")
    args = parser.parse_args(argv)
    if HOST not in ("127.0.0.1", "localhost"):
        parser.error("本机服务仅监听回环地址，托管部署需使用部署入口")
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

    srv = ThreadingHTTPServer((HOST, args.port), Handler)
    message = "尚未连接数据，请设置 HEALTH_CONFIG 并重启服务"
    configure_workspace(None)
    try:
        ws = load_workspace(args.db)
        if ws is not None:
            if ws.adapter != "local":
                raise WorkspaceError("请通过 WorkBuddy 部署入口使用该配置")
            if not ws.allow_create and not ws.db_path.is_file():
                raise WorkspaceError("配置的数据文件不存在，请先运行显式初始化或迁移，再重启服务")
            configure_workspace(ws)
            init_db()
            health_features.install(sys.modules[__name__])
            run_housekeeping()
    except WorkspaceError as error:
        message = str(error)
        configure_workspace(None)
    except (OSError, sqlite3.Error):
        message = "无法打开数据库或存储目录，请核对配置和权限"
        configure_workspace(None)
    srv.workspace_message = message
    url = f"http://{HOST}:{srv.server_port}/"
    print("")
    print("  健康档案 · 本机服务")
    print("  ------------------------------------")
    print(f"  打开   {url}")
    if current_workspace() is None:
        print(f"  数据   {message}")
    else:
        print(f"  数据   {db_path()}")
        print(f"  图片   {image_dir()}")
        print(f"  备份   {_backup_dir()}")
    print("  退出   关掉这个窗口，或按 Ctrl+C")
    print("")

    def reminder_loop():
        # 常驻时定期复查：每 6 小时看一次是否该提醒导出（到期才打印，不刷屏）
        while True:
            time.sleep(6 * 3600)
            try:
                st = export_status()
                if st["due"]:
                    print("  提醒   " + export_reminder_text(st))
            except Exception:
                pass

    if current_workspace() is not None:
        threading.Thread(target=reminder_loop, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  已停止。")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main(sys.argv[1:])

"""SQLite schema shared by the services and the offline upgrade tool.

The caller owns the transaction. Observations are a read projection of the domain records.
Triggers keep this projection atomic with the originating write.
Each database represents one archive member. Online code only creates or reads
a complete v3 database; upgrading older databases lives in Tools/schema_upgrade.py.
"""
from __future__ import annotations

import json
import re
import sqlite3
from typing import NamedTuple

SCHEMA_VERSION = 3
COMPARATORS = ("", "<", "<=", ">", ">=", "=")
VITAL_TIME_PREFIX = "vital.measuredTime:"
_VITAL_TIME_RE = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
_VITAL_DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def valid_vital_time(value):
    return isinstance(value, str) and _VITAL_TIME_RE.fullmatch(value) is not None

LAB_COLUMNS = {
    "comparator": "TEXT NOT NULL DEFAULT '' CHECK (comparator IN ('','<','<=','>','>=','='))",
    "observed_at": "TEXT NOT NULL DEFAULT ''",
    "time_precision": "TEXT NOT NULL DEFAULT ''",
    "context_json": "TEXT NOT NULL DEFAULT 'null'",
    "metric_id": "TEXT NOT NULL DEFAULT ''",
    "source_id": "TEXT NOT NULL DEFAULT ''",
    "batch_id": "TEXT NOT NULL DEFAULT ''",
    "result_kind": "TEXT NOT NULL DEFAULT '' CHECK (result_kind IN ('','number','qualitative','missing'))",
    "raw_value_json": "TEXT NOT NULL DEFAULT 'null'",
    "extensions_json": "TEXT NOT NULL DEFAULT '{}'",
}


def _run_ddl(connection, script):
    # executescript commits a caller's open transaction in Python 3.10.
    statement = ""
    for line in script.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            connection.execute(statement)
            statement = ""
    if statement.strip():
        raise ValueError("incomplete health schema DDL")


def _require_transaction(connection):
    if not connection.in_transaction:
        raise ValueError("health schema changes require a caller-owned transaction")


def is_empty(connection):
    return connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1"
    ).fetchone() is None


def _columns(connection, table):
    return {row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')}


def _version(connection):
    if not _columns(connection, "schema_version"):
        return 0
    rows = connection.execute("SELECT v FROM schema_version").fetchall()
    if not rows:
        return 0
    if len(rows) != 1 or type(rows[0][0]) is not int or rows[0][0] < 0:
        raise ValueError("invalid schema_version ledger")
    return rows[0][0]


def _set_version(connection, version):
    connection.execute("CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)")
    connection.execute("DELETE FROM schema_version")
    connection.execute("INSERT INTO schema_version (v) VALUES (?)", (version,))


def is_current(connection):
    try:
        return _version(connection) == SCHEMA_VERSION
    except (ValueError, sqlite3.Error):
        return False


RECORD_DDL = """
CREATE TABLE IF NOT EXISTS labs (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL,
  name TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL,
  low REAL, high REAL, source TEXT DEFAULT '', note TEXT DEFAULT '',
  report_id TEXT DEFAULT '', qualitative TEXT DEFAULT '', flag TEXT DEFAULT '',
  comparator TEXT NOT NULL DEFAULT '' CHECK (comparator IN ('','<','<=','>','>=','=')),
  observed_at TEXT NOT NULL DEFAULT '',
  time_precision TEXT NOT NULL DEFAULT '',
  context_json TEXT NOT NULL DEFAULT 'null',
  metric_id TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  result_kind TEXT NOT NULL DEFAULT '' CHECK (result_kind IN ('','number','qualitative','missing')),
  raw_value_json TEXT NOT NULL DEFAULT 'null',
  extensions_json TEXT NOT NULL DEFAULT '{}'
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
  report_id TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER, revision INTEGER NOT NULL DEFAULT 0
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
"""

MODEL_DDL = """
CREATE TABLE health_metric (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    domain TEXT NOT NULL,
    definition_unit TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('defined','external','unknown'))
);
CREATE TABLE health_source (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    locator TEXT NOT NULL DEFAULT ''
);
INSERT INTO health_source (id,kind) VALUES ('unknown','unknown');
CREATE TABLE health_import_batch (
    id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL REFERENCES health_source(id),
    imported_at TEXT,
    description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE health_observation (
    id TEXT PRIMARY KEY NOT NULL,
    origin_table TEXT NOT NULL,
    origin_id TEXT NOT NULL,
    origin_field TEXT NOT NULL,
    metric_id TEXT NOT NULL REFERENCES health_metric(id),
    observed_at TEXT NOT NULL,
    time_precision TEXT NOT NULL,
    value REAL,
    qualitative TEXT NOT NULL,
    raw_value_json TEXT,
    unit TEXT NOT NULL,
    comparator TEXT NOT NULL CHECK (comparator IN ('','<','<=','>','>=','=')),
    reference_low REAL,
    reference_high REAL,
    context_json TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES health_source(id),
    batch_id TEXT REFERENCES health_import_batch(id),
    report_ref TEXT NOT NULL,
    UNIQUE (origin_table, origin_id, origin_field)
);
CREATE INDEX health_observation_metric_at ON health_observation (metric_id, observed_at);
CREATE INDEX health_observation_report ON health_observation (report_ref) WHERE report_ref <> '';
-- Explicit links attach one observation to multiple records without copying its value.
CREATE TABLE health_observation_context (
    observation_id TEXT NOT NULL REFERENCES health_observation(id) ON DELETE CASCADE,
    weight_id TEXT REFERENCES weights(id) ON DELETE CASCADE,
    body_id TEXT REFERENCES body(id) ON DELETE CASCADE,
    vital_id TEXT REFERENCES vitals(id) ON DELETE CASCADE,
    sleep_id TEXT REFERENCES sleep_log(id) ON DELETE CASCADE,
    diet_id TEXT REFERENCES diet_day(id) ON DELETE CASCADE,
    report_id TEXT REFERENCES reports(id) ON DELETE CASCADE,
    CHECK ((weight_id IS NOT NULL) + (body_id IS NOT NULL) + (vital_id IS NOT NULL)
         + (sleep_id IS NOT NULL) + (diet_id IS NOT NULL) + (report_id IS NOT NULL) = 1)
);
CREATE UNIQUE INDEX health_context_weight ON health_observation_context(observation_id,weight_id);
CREATE UNIQUE INDEX health_context_body ON health_observation_context(observation_id,body_id);
CREATE UNIQUE INDEX health_context_vital ON health_observation_context(observation_id,vital_id);
CREATE UNIQUE INDEX health_context_sleep ON health_observation_context(observation_id,sleep_id);
CREATE UNIQUE INDEX health_context_diet ON health_observation_context(observation_id,diet_id);
CREATE UNIQUE INDEX health_context_report ON health_observation_context(observation_id,report_id);
CREATE TABLE health_change (
    seq INTEGER PRIMARY KEY,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('insert','update','delete')),
    changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    before_json TEXT,
    after_json TEXT
);
CREATE TABLE health_device (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    source_id TEXT REFERENCES health_source(id)
);
CREATE TABLE health_activity (
    id TEXT PRIMARY KEY NOT NULL,
    started_at TEXT NOT NULL DEFAULT '',
    ended_at TEXT NOT NULL DEFAULT '',
    activity_type TEXT NOT NULL DEFAULT '',
    device_id TEXT REFERENCES health_device(id) ON DELETE SET NULL,
    source_id TEXT NOT NULL DEFAULT 'unknown' REFERENCES health_source(id)
);
CREATE TABLE health_prescription (
    id TEXT PRIMARY KEY NOT NULL,
    visit_id TEXT REFERENCES visit(id) ON DELETE SET NULL,
    medication_id TEXT REFERENCES medication(id) ON DELETE SET NULL,
    prescribed_at TEXT NOT NULL DEFAULT '',
    directions TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL DEFAULT 'unknown' REFERENCES health_source(id)
);
CREATE TABLE health_goal (
    id TEXT PRIMARY KEY NOT NULL,
    problem_id TEXT REFERENCES issue_status(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    metric_id TEXT REFERENCES health_metric(id),
    target_value REAL,
    target_unit TEXT,
    due_at TEXT
);
CREATE TABLE health_plan (
    id TEXT PRIMARY KEY NOT NULL,
    goal_id TEXT REFERENCES health_goal(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    starts_at TEXT,
    ends_at TEXT
);
CREATE TABLE health_analysis (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    algorithm TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    calculated_at TEXT NOT NULL,
    result_json TEXT NOT NULL,
    stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1))
);
CREATE TABLE health_analysis_evidence (
    analysis_id TEXT NOT NULL REFERENCES health_analysis(id) ON DELETE CASCADE,
    observation_id TEXT NOT NULL,
    PRIMARY KEY (analysis_id, observation_id)
);
CREATE VIEW health_profile AS SELECT k AS field, v AS value, updated_at FROM profile_override;
CREATE VIEW health_diagnosis AS
    SELECT id AS visit_id, diagnosis AS recorded_text FROM visit
    WHERE NULLIF(TRIM(diagnosis),'') IS NOT NULL;
CREATE VIEW health_treatment AS SELECT id, date, name, hospital, note FROM surgery;
CREATE VIEW health_attachment AS
    SELECT 'report:' || id AS id, 'report' AS owner_type, id AS owner_id, file AS locator
    FROM reports WHERE NULLIF(file,'') IS NOT NULL
    UNION ALL
    SELECT 'diet:' || day.id || ':' || part.key, 'diet_day', day.id, part.value
    FROM diet_day day, json_each(CASE WHEN json_valid(day.photo) AND substr(ltrim(day.photo),1,1)='{'
                                    THEN day.photo ELSE '{}' END) part
    WHERE part.type='text' AND part.value <> ''
    UNION ALL
    SELECT 'diet:' || id, 'diet_day', id, photo FROM diet_day
    WHERE NULLIF(photo,'') IS NOT NULL AND substr(ltrim(photo),1,1)<>'{';
CREATE VIEW health_legacy_analysis AS
    SELECT 'diet_week:' || id AS id, 'weekly_review' AS kind,
        'unknown' AS algorithm_version, id AS legacy_id, '' AS evidence_locator FROM diet_week
    UNION ALL
    SELECT 'diet_photo:' || id, 'nutrition_estimate', 'unknown', id, COALESCE(photo,'')
    FROM diet_day WHERE NULLIF(nutrition,'') IS NOT NULL;
CREATE TRIGGER health_analysis_evidence_insert BEFORE INSERT ON health_analysis_evidence
WHEN NOT EXISTS (SELECT 1 FROM health_observation WHERE id=NEW.observation_id)
BEGIN
    SELECT RAISE(ABORT, 'analysis evidence observation does not exist');
END;
CREATE TRIGGER health_analysis_evidence_delete AFTER DELETE ON health_observation
BEGIN
    UPDATE health_analysis SET stale=1 WHERE id IN
        (SELECT analysis_id FROM health_analysis_evidence WHERE observation_id=OLD.id);
    DELETE FROM health_observation_context WHERE observation_id=OLD.id;
END;
CREATE TRIGGER health_analysis_evidence_update AFTER UPDATE ON health_observation
BEGIN
    UPDATE health_analysis SET stale=1 WHERE id IN
        (SELECT analysis_id FROM health_analysis_evidence WHERE observation_id=OLD.id);
END;
"""


class Metric(NamedTuple):
    field: str
    id: str
    name: str
    unit: str


MEASUREMENTS = {
    "weights": (
        Metric("kg", "body.weight", "Weight", "kg"),
        Metric("waist", "body.waist", "Waist circumference", "cm"),
        Metric("body_fat", "body.fat_percent", "Body fat", "%"),
        Metric("muscle", "body.muscle_mass", "Muscle mass", "kg"),
        Metric("bmi", "body.bmi", "Body mass index", "kg/m²"),
        Metric("visceral_fat", "body.visceral_fat_rating", "Visceral fat rating", ""),
        Metric("bmr", "body.bmr", "Basal metabolic rate", "kcal/d"),
        Metric("bone", "body.bone_mass", "Bone mass", "kg"),
    ),
    "body": (
        Metric("chest", "body.chest", "Chest circumference", "cm"),
        Metric("waist", "body.waist", "Waist circumference", "cm"),
        Metric("hip", "body.hip", "Hip circumference", "cm"),
    ),
    "vitals": (
        Metric("systolic", "vitals.systolic", "Systolic blood pressure", "mmHg"),
        Metric("diastolic", "vitals.diastolic", "Diastolic blood pressure", "mmHg"),
        Metric("pulse", "vitals.pulse", "Pulse", "beats/min"),
        Metric("temperature", "vitals.temperature", "Temperature", "°C"),
        Metric("spo2", "vitals.spo2", "Oxygen saturation", "%"),
        Metric("glucose", "vitals.glucose", "Blood glucose", "mmol/L"),
    ),
    "sleep_log": (
        Metric("duration", "sleep.duration", "Sleep duration", "h"),
        Metric("score", "sleep.score", "Sleep score", ""),
    ),
    "diet_day": (
        Metric("morning_weight", "body.weight", "Weight", "kg"),
        Metric("waist", "body.waist", "Waist circumference", "cm"),
        Metric("sleep", "sleep.duration", "Sleep duration", "h"),
        Metric("kcal_center", "diet.energy_estimate", "Estimated energy intake", "kcal"),
    ),
    "symptom": (Metric("severity", "symptom.severity", "Self-reported symptom severity", ""),),
}

OBSERVATION_COLUMNS = (
    "id", "origin_table", "origin_id", "origin_field", "metric_id", "observed_at",
    "time_precision", "value", "qualitative", "raw_value_json", "unit", "comparator",
    "reference_low", "reference_high", "context_json", "source_id", "batch_id", "report_ref",
)


def _literal(value):
    return "'" + value.replace("'", "''") + "'"


def _time_precision(time):
    return (f"CASE WHEN {time} GLOB '????-??-??' THEN 'day' "
            f"WHEN {time} GLOB '????-??-??[T ]??:??:??.*' THEN 'subsecond' "
            f"WHEN {time} GLOB '????-??-??[T ]??:??:??*' THEN 'second' "
            f"WHEN {time} GLOB '????-??-??[T ]??:??*' THEN 'minute' "
            f"WHEN {time} GLOB '????-??' THEN 'month' "
            f"WHEN {time} GLOB '????' THEN 'year' ELSE 'unknown' END")


def _legacy_source(label):
    return f"COALESCE('legacy:' || NULLIF(lower(hex({label})),''), 'unknown')"


def _lab_projection(columns):
    def column(name, default):
        return f"l.{name}" if name in columns else default

    qualitative = "COALESCE(" + column("qualitative", "''") + ",'')"
    kind = column("result_kind", "''")
    number = (f"CASE WHEN {kind}='number' THEN l.value "
              f"WHEN {kind}='' AND NOT (l.value IS 0 AND {qualitative}<>'') THEN l.value END")
    observed_at = f"COALESCE(NULLIF({column('observed_at', 'NULL')},''), l.date, '')"
    precision = f"COALESCE(NULLIF({column('time_precision', 'NULL')},''), {_time_precision(observed_at)})"
    context = column("context_json", "'null'")
    ext = column("extensions_json", "'{}'")
    metric_key = f"""json_array(l.name,l.category,l.unit,
        json_extract({ext},'$.method'), COALESCE(json_extract({ext},'$.specimen'),r.specimen))"""
    metric = f"COALESCE(NULLIF({column('metric_id', 'NULL')},''), 'lab:unknown:' || lower(hex({metric_key})))"
    source = f"COALESCE(NULLIF({column('source_id', 'NULL')},''), {_legacy_source('l.source')})"
    raw = f"CASE WHEN {kind}='' THEN json_quote(l.value) ELSE {column('raw_value_json', 'NULL')} END"
    return f"""
        SELECT 'labs:value:' || l.id, 'labs', l.id, 'value', {metric}, {observed_at},
            {precision}, {number}, {qualitative}, {raw}, l.unit, {column('comparator', "''")},
            l.low, l.high, {context}, {source}, NULLIF({column('batch_id', 'NULL')},''),
            COALESCE(l.report_id,'')
        FROM labs l LEFT JOIN reports r ON r.id=l.report_id WHERE l.id IS NOT NULL
    """


def _daily_projection(table, metric, columns):
    time = "COALESCE(date,'')"
    value, unit = f'"{metric.field}"', _literal(metric.unit)
    context = "'null'"
    low = high = "NULL"
    if table == "weights":
        context = "json_object('tag',tag)"
    if table == "vitals" and metric.field == "glucose":
        context = "json_object('glucoseTag',glucose_tag)"
    if table == "sleep_log":
        context = "json_object('bedtime',bedtime,'wake',wake)"
        if metric.field == "duration":
            value = "COALESCE(hours,minutes)"
            unit = "CASE WHEN hours IS NULL THEN 'min' ELSE 'h' END"
    if table == "diet_day":
        context = "json_object('scene','dietLog')"
        if metric.field == "kcal_center":
            low, high = "kcal_low", "kcal_high"
    if table == "symptom":
        context = "json_object('part',part,'trigger',\"trigger\")"
    source = _legacy_source("source") if "source" in columns else "'unknown'"
    if metric.field != "duration" and metric.field not in columns:
        return None
    recorded = f"{value} IS NOT NULL"
    if table == "diet_day" and metric.field == "kcal_center":
        recorded += " OR kcal_low IS NOT NULL OR kcal_high IS NOT NULL"
    return f"""
        SELECT '{table}:{metric.field}:' || id, '{table}', id, '{metric.field}', '{metric.id}', {time},
            {_time_precision(time)}, {value}, '', json_quote({value}), {unit}, '', {low}, {high},
            {context}, {source}, NULL, ''
        FROM {table} WHERE id IS NOT NULL AND ({recorded})
    """


def _projection(connection):
    selections = []
    labs = _columns(connection, "labs")
    if labs and _columns(connection, "reports"):
        selections.append(_lab_projection(labs))
    for table, metrics in MEASUREMENTS.items():
        columns = _columns(connection, table)
        if columns:
            selections.extend(query for metric in metrics if (query := _daily_projection(table, metric, columns)))
    return " UNION ALL ".join(selections)


def _seed_metrics(connection):
    definitions = {}
    for metrics in MEASUREMENTS.values():
        for metric in metrics:
            definitions[metric.id] = (metric.id, metric.name, metric.id.split(".")[0], metric.unit, "defined")
    connection.executemany(
        "INSERT INTO health_metric (id,name,domain,definition_unit,kind) VALUES (?,?,?,?,?)",
        definitions.values(),
    )


def _sync_observations(predicate):
    columns = ",".join(OBSERVATION_COLUMNS)
    updates = OBSERVATION_COLUMNS[4:]
    changed = " OR ".join(f"health_observation.{c} IS NOT excluded.{c}" for c in updates)
    assignments = ",".join(f"{c}=excluded.{c}" for c in updates)
    return f"""
        INSERT INTO health_source (id,kind,label)
        SELECT o.source_id,
               CASE WHEN o.source_id LIKE 'legacy:%' THEN 'legacy' ELSE 'external' END,
               COALESCE(l.source,s.source,'')
        FROM health_expected_observation o
        LEFT JOIN labs l ON o.origin_table='labs' AND l.id=o.origin_id
        LEFT JOIN sleep_log s ON o.origin_table='sleep_log' AND s.id=o.origin_id
        WHERE ({predicate}) AND o.source_id<>'unknown'
        ON CONFLICT(id) DO NOTHING;
        INSERT INTO health_import_batch (id,source_id)
        SELECT o.batch_id,o.source_id FROM health_expected_observation o
        WHERE ({predicate}) AND o.batch_id IS NOT NULL ON CONFLICT(id) DO NOTHING;
        INSERT INTO health_metric (id,name,domain,definition_unit,kind)
        SELECT o.metric_id,l.name,'lab',o.unit,
               CASE WHEN l.metric_id='' THEN 'unknown' ELSE 'external' END
        FROM health_expected_observation o JOIN labs l ON o.origin_table='labs' AND l.id=o.origin_id
        WHERE ({predicate}) ON CONFLICT(id) DO NOTHING;
        INSERT INTO health_observation ({columns})
        SELECT {columns} FROM health_expected_observation o WHERE ({predicate})
        ON CONFLICT(id) DO UPDATE SET {assignments} WHERE {changed};
    """


def _observation_triggers(connection):
    for table in ("labs", *MEASUREMENTS):
        new = f"o.origin_table='{table}' AND o.origin_id=NEW.id"
        old = f"origin_table='{table}' AND origin_id=OLD.id"
        for operation in ("INSERT", "UPDATE", "DELETE"):
            remove = ""
            if operation == "DELETE":
                remove = f"DELETE FROM health_observation WHERE {old};"
            elif operation == "UPDATE":
                remove = f"""DELETE FROM health_observation WHERE {old}
                    AND (OLD.id IS NOT NEW.id OR id NOT IN
                         (SELECT id FROM health_expected_observation o WHERE {new}));"""
            else:
                remove = f"""DELETE FROM health_observation WHERE
                    origin_table='{table}' AND origin_id=NEW.id AND id NOT IN
                        (SELECT id FROM health_expected_observation o WHERE {new});"""
            sync = _sync_observations(new) if operation != "DELETE" else ""
            connection.execute(f"""CREATE TRIGGER health_observe_{table}_{operation.lower()}
                AFTER {operation} ON {table} BEGIN {remove} {sync} END""")
    connection.execute(f"""CREATE TRIGGER health_observe_report_specimen AFTER UPDATE OF specimen ON reports
        WHEN OLD.specimen IS NOT NEW.specimen BEGIN
            {_sync_observations("o.origin_table='labs' AND o.report_ref=NEW.id")}
        END""")
    connection.execute(f"""CREATE TRIGGER health_observe_report_insert AFTER INSERT ON reports BEGIN
            {_sync_observations("o.origin_table='labs' AND o.report_ref=NEW.id")}
        END""")


def _audit_triggers(connection):
    tables = {
        "profile_override": ("k",), "allergy": ("id",), "family_history": ("id",),
        "surgery": ("id",), "reports": ("id",), "visit": ("id",),
        "visit_reports": ("visit_id", "report_id"), "medication": ("id",),
        "issue_status": ("id",), "todo_item": ("id",), "todo": ("k",),
        "diet_week": ("id",), "labs": ("id",), **dict.fromkeys(MEASUREMENTS, ("id",)),
        **dict.fromkeys(("health_goal", "health_plan", "health_device", "health_activity",
                         "health_prescription", "health_analysis"), ("id",)),
    }
    for table, key in tables.items():
        columns = [row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')]
        def snapshot(prefix):
            return "json_object(" + ",".join(f"'{c}',{prefix}.\"{c}\"" for c in columns) + ")"
        prefix_changed = " OR ".join(f'OLD."{c}" IS NOT NEW."{c}"' for c in columns)
        for operation in ("insert", "update", "delete"):
            where = f"WHEN {prefix_changed}" if operation == "update" else ""
            before = snapshot("OLD") if operation != "insert" else "NULL"
            after = snapshot("NEW") if operation != "delete" else "NULL"
            prefix = "OLD" if operation == "delete" else "NEW"
            parts = [f"{prefix}.{c}" for c in key]
            key_sql = parts[0] if len(parts) == 1 else f"json_array({','.join(parts)})"
            connection.execute(f"""CREATE TRIGGER health_audit_{table}_{operation}
                AFTER {operation} ON "{table}" {where} BEGIN
                  INSERT INTO health_change (entity,entity_id,operation,before_json,after_json)
                  VALUES ('{table}',COALESCE({key_sql},''),'{operation}',{before},{after});
                END""")


def _primary_report(visit_id):
    return f"""COALESCE((SELECT report_id FROM visit_reports WHERE visit_id={visit_id}
                        ORDER BY created_at,report_id LIMIT 1),'')"""


def _relationship_triggers(connection):
    for operation in ("INSERT", "UPDATE"):
        connection.execute(f"""CREATE TRIGGER health_check_visit_reports_{operation.lower()}
            BEFORE {operation} ON visit_reports
            WHEN NOT EXISTS (SELECT 1 FROM visit WHERE id=NEW.visit_id)
              OR NOT EXISTS (SELECT 1 FROM reports WHERE id=NEW.report_id)
            BEGIN SELECT RAISE(ABORT,'visit/report link requires existing records'); END""")
    for operation in ("INSERT", "UPDATE", "DELETE"):
        references = ["NEW.visit_id"] if operation != "DELETE" else []
        if operation != "INSERT":
            references.append("OLD.visit_id")
        synchronize = "\n".join(
            f"UPDATE visit SET report_id={_primary_report(vid)} "
            f"WHERE id={vid} AND report_id IS NOT {_primary_report(vid)};"
            for vid in references
        )
        connection.execute(f"""CREATE TRIGGER health_primary_report_{operation.lower()}
            AFTER {operation} ON visit_reports BEGIN {synchronize} END""")
    _run_ddl(connection, """
        CREATE TRIGGER health_delete_visit AFTER DELETE ON visit BEGIN
            DELETE FROM visit_reports WHERE visit_id=OLD.id;
            UPDATE medication SET visit_id='' WHERE visit_id=OLD.id;
            UPDATE todo_item SET visit_id='' WHERE visit_id=OLD.id;
            UPDATE health_prescription SET visit_id=NULL WHERE visit_id=OLD.id;
        END;
        CREATE TRIGGER health_delete_report AFTER DELETE ON reports BEGIN
            UPDATE visit SET revision=revision+1 WHERE id IN
                (SELECT visit_id FROM visit_reports WHERE report_id=OLD.id);
            DELETE FROM visit_reports WHERE report_id=OLD.id;
            UPDATE labs SET report_id='' WHERE report_id=OLD.id;
        END;
    """)
    for table, column in (("weights", "weight_id"), ("body", "body_id"), ("vitals", "vital_id"),
                          ("sleep_log", "sleep_id"), ("diet_day", "diet_id"), ("reports", "report_id")):
        connection.execute(f"""CREATE TRIGGER health_context_delete_{table}
            AFTER DELETE ON {table} BEGIN
                DELETE FROM health_observation_context WHERE {column}=OLD.id;
            END""")


_CURRENT_TABLES = frozenset((
    "labs", "reports", "weights", "body", "todo", "meta", "allergy",
    "family_history", "surgery", "visit", "medication", "vitals", "symptom",
    "diet_day", "diet_week", "sleep_log", "issue_status", "todo_item",
    "visit_reports", "profile_override", "schema_version",
    "health_metric", "health_source", "health_import_batch",
    "health_observation", "health_observation_context", "health_change",
    "health_device", "health_activity", "health_prescription", "health_goal",
    "health_plan", "health_analysis", "health_analysis_evidence",
))


_OBSERVATION_TRIGGERS = {
    f"health_observe_{table}_{op}"
    for table in ("labs", *MEASUREMENTS)
    for op in ("insert", "update", "delete")
}


def _complete_current(connection):
    if not is_current(connection):
        return False
    try:
        tables = {row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
        triggers = {row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='trigger'")}
        views = {row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='view'")}
    except sqlite3.Error:
        return False
    return (_CURRENT_TABLES <= tables and _OBSERVATION_TRIGGERS <= triggers and "health_expected_observation" in views
            and "revision" in _columns(connection, "visit")
            and LAB_COLUMNS.keys() <= _columns(connection, "labs"))


class SchemaError(ValueError):
    """A workspace requires offline migration or repair."""


def require_current(connection):
    """Reject anything but a complete v3 database with offline upgrade guidance."""
    if not _complete_current(connection):
        raise SchemaError(
            "健康档案数据库不是完整的 v3 结构；请停服后运行 Tools/health_upgrade.py 执行离线升级")


def install_model(connection):
    """Install the v3 model tables, view, seeds and triggers in the caller's transaction."""
    _require_transaction(connection)
    _run_ddl(connection, MODEL_DDL)
    columns = ",".join(OBSERVATION_COLUMNS)
    connection.execute(f"CREATE VIEW health_expected_observation ({columns}) AS {_projection(connection)}")
    _seed_metrics(connection)
    _run_ddl(connection, _sync_observations("1"))
    _observation_triggers(connection)
    _audit_triggers(connection)
    _relationship_triggers(connection)
    _set_version(connection, SCHEMA_VERSION)


def initialize(connection):
    """Create a complete v3 schema in an empty database inside the caller's transaction."""
    _require_transaction(connection)
    if not is_empty(connection):
        raise ValueError(
            "health schema initialize requires an empty database; "
            "use Tools/health_upgrade.py for offline upgrade")
    _run_ddl(connection, RECORD_DDL)
    install_model(connection)


def validate(connection):
    """Return integrity and model errors without changing the database."""
    errors = []
    try:
        if not _complete_current(connection):
            return ["health schema is incomplete or not current"]
        registry = _columns(connection, "members")
        if registry and not {"id", "name", "relation", "created_at"}.issubset(registry):
            errors.append("incomplete member registry")
        if any(row[0] != "ok" for row in connection.execute("PRAGMA quick_check")):
            errors.append("SQLite integrity check failed")
        if connection.execute("PRAGMA foreign_key_check").fetchone():
            errors.append("SQLite foreign key check failed")
        columns = ",".join(OBSERVATION_COLUMNS)
        expected = f"SELECT {columns} FROM health_expected_observation"
        actual = f"SELECT {columns} FROM health_observation"
        if (connection.execute(f"{expected} EXCEPT {actual} LIMIT 1").fetchone()
                or connection.execute(f"{actual} EXCEPT {expected} LIMIT 1").fetchone()):
            errors.append("observation index differs from compatibility records")
        if connection.execute("""
            SELECT 1 FROM visit_reports vr
            LEFT JOIN visit v ON v.id=vr.visit_id LEFT JOIN reports r ON r.id=vr.report_id
            WHERE v.id IS NULL OR r.id IS NULL LIMIT 1
        """).fetchone():
            errors.append("dangling visit/report link")
        if connection.execute(f"SELECT 1 FROM visit WHERE report_id IS NOT {_primary_report('visit.id')} LIMIT 1").fetchone():
            errors.append("visit primary report differs from visit_reports")
        for table in ("medication", "todo_item"):
            if connection.execute(f"""SELECT 1 FROM {table} t WHERE NULLIF(t.visit_id,'') IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM visit WHERE id=t.visit_id) LIMIT 1""").fetchone():
                errors.append(f"dangling {table}/visit link")
    except (sqlite3.Error, ValueError):
        errors.append("health schema is missing or unreadable")
    return errors


def _observations(connection, origin, prefix=""):
    rows = connection.execute(f"""{prefix}
        SELECT o.id,o.metric_id,o.observed_at,o.value,o.qualitative,o.unit,o.comparator,o.context_json,
               o.source_id,COALESCE(r.id,''),o.batch_id,o.time_precision,o.raw_value_json,
               o.reference_low,o.reference_high,o.origin_table,o.origin_id,o.origin_field
        FROM {origin} o LEFT JOIN reports r ON r.id=o.report_ref
        ORDER BY o.observed_at,o.id
    """)
    keys = ("id", "metricId", "observedAt", "value", "qualitative", "unit", "comparator", "context",
            "sourceId", "reportId", "batchId", "timePrecision", "rawValue",
            "referenceLow", "referenceHigh", "originTable", "originId", "originField")
    observations = []
    for row in rows:
        observation = dict(zip(keys, row))
        for key in ("rawValue", "context"):
            observation[key] = json.loads(observation[key]) if observation[key] is not None else None
        observations.append(observation)
    return observations


def list_observations(connection):
    """Read normalized observations from the current v3 model, without writes."""
    require_current(connection)
    observations = _observations(connection, "health_observation")
    times = {}
    for row in connection.execute(
            "SELECT k,v FROM meta WHERE substr(k,1,?)=?",
            (len(VITAL_TIME_PREFIX), VITAL_TIME_PREFIX)):
        if valid_vital_time(row[1]):
            times[row[0][len(VITAL_TIME_PREFIX):]] = row[1]
    for observation in observations:
        if observation["originTable"] != "vitals":
            continue
        time = times.get(observation["originId"])
        observed = observation["observedAt"] or ""
        if time and _VITAL_DATE_RE.fullmatch(observed):
            observation["observedAt"] = f"{observed}T{time}"
            observation["timePrecision"] = "minute"
    return observations

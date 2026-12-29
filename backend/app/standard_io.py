# -*- coding: utf-8 -*-
"""标准格式（SQLite / CSV）整包导出与按档案码导入。

隐私约定（不可违反）：
- 导出包完全匿名：只写「档案码」(= 成员 id)，绝不写姓名 / 关系 / 任何个人信息。
- 归属在导入时决定：由操作者为每个档案码填写目标档案码（可新建），数据才落库。
- 导出包覆盖所有成员的档案，包内每个档案一份 SQLite 库或按档案码分组的 CSV。
- 「合并」模式按既有去重规则跳过重复；「覆盖」模式整表替换目标档案。
- 报告图片不在 SQLite/CSV 包里；需要连图片一起搬家用原有 JSON 备份。
"""
from __future__ import annotations

import csv
import io
import json
import sqlite3
import tempfile
import time
import zipfile
from contextlib import closing
from pathlib import Path
from typing import Any
from uuid import uuid4

from .db import advance_snapshot, connect, snapshot_version
from .deps import profile_context, valid_profile_id
import health_services as hf
import health_repository as hs

MANIFEST = 'health-archive-standard.json'
META_TABLE = '_export_meta'
FORMAT_SQLITE = 'sqlite'
FORMAT_CSV = 'csv'
CODE_LABEL = '档案码'

LIST_TABLES: list[tuple[str, str]] = [
    ('labs', 'labs.csv'),
    ('reports', 'reports.csv'),
    ('weights', 'weights.csv'),
    ('body', 'body.csv'),
    ('allergies', 'allergies.csv'),
    ('familyHistory', 'family_history.csv'),
    ('surgeries', 'surgeries.csv'),
    ('visits', 'visits.csv'),
    ('medications', 'medications.csv'),
    ('vitals', 'vitals.csv'),
    ('symptoms', 'symptoms.csv'),
    ('dietDays', 'diet_days.csv'),
    ('dietWeeks', 'diet_weeks.csv'),
    ('sleepLogs', 'sleep_logs.csv'),
    ('todoItems', 'todo_items.csv'),
]
DICT_TABLES: list[tuple[str, str]] = [
    ('done', 'done.csv'),
    ('issueStatus', 'issue_status.csv'),
    ('profileOverrides', 'profile_overrides.csv'),
    ('organizer', 'organizer.csv'),
]
ALL_KEYS = [k for k, _ in LIST_TABLES + DICT_TABLES]
DICT_KEYS = {k for k, _ in DICT_TABLES}


class MappingError(ValueError):
    """档案包来源或目标映射无效，可将提示显示给操作人。"""


class LegacyPackageError(ValueError):
    """旧版 SQLite 标准包需要先离线升级。"""


class ImportConflict(ValueError):
    """目标成员在预览后已变化，需重新预览后再导入。"""


class HistoryUnavailable(RuntimeError):
    """无法创建写前回退点，阻止覆盖。"""


def _counts(payload: dict[str, Any]) -> dict[str, int]:
    return {
        k: len(v) if isinstance(v, (list, dict)) else 0
        for k, v in payload.items() if k in ALL_KEYS
    }


def _manifest(kind: str) -> dict[str, Any]:
    return {
        'format': 'health-archive-standard',
        'version': 1,
        'kind': kind,
        'exportedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'anonymous': True,
        'note': '本包匿名，仅用档案码标识各档案，不含姓名或关系；导入时需填写目标档案码决定归属。'
                '报告图片不在本包内，需连图片一起迁移请用 JSON 完整备份。',
        'codeLabel': CODE_LABEL,
        'archives': [],
    }


def _write_csv(z: zipfile.ZipFile, name: str, rows: list[dict], columns: list[str]) -> None:
    s = io.StringIO()
    w = csv.DictWriter(s, fieldnames=columns, extrasaction='ignore', lineterminator='\n')
    w.writeheader()
    for r in rows:
        w.writerow({k: ('' if r.get(k) is None else r.get(k)) for k in columns})
    z.writestr(name, s.getvalue().encode('utf-8-sig'))


# ---------------------------------------------------------------- 导出 SQLite

def _sanitize_organizer_for_export(org: Any) -> Any:
    """标准导出包承诺不含原件：剥离 organizer.inbox 中的 fileData（无论是 dataURL 还是 /files/ 路径）。"""
    if not isinstance(org, dict) or not isinstance(org.get('inbox'), list):
        return org
    cleaned_inbox = []
    for item in org['inbox']:
        if isinstance(item, dict):
            row = {k: v for k, v in item.items() if k != 'fileData'}
            cleaned_inbox.append(row)
        else:
            cleaned_inbox.append(item)
    out = dict(org)
    out['inbox'] = cleaned_inbox
    return out


def build_sqlite(exports: Path) -> bytes:
    """每个档案一份 SQLite 备份库，打成 ZIP；只写档案码。"""
    buf = io.BytesIO()
    man = _manifest(FORMAT_SQLITE)
    exports.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=exports) as directory, \
            zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        tmp = Path(directory) / 'archive.db'
        for m in hf.profiles():
            pid = m['id']
            if not valid_profile_id(pid):
                continue
            with hf.scope(pid):
                source = hs.db_path()
            if not source.is_file():
                continue
            arc = f'archives/{pid}.db'
            with closing(_read_only(source)) as src, closing(sqlite3.connect(tmp)) as dst:
                src.backup(dst)
                dst.execute('DROP TABLE IF EXISTS members')
                dst.execute('DROP TABLE IF EXISTS ai_chat')
                tables = {row[0] for row in dst.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
                for name in ('profile_override', 'health_change'):
                    if name in tables:
                        dst.execute(f'DELETE FROM {name}')
                if 'meta' in tables:
                    org_row = dst.execute("SELECT v FROM meta WHERE k='organizer'").fetchone()
                    if org_row and org_row[0]:
                        try:
                            org_obj = json.loads(org_row[0])
                            cleaned = _sanitize_organizer_for_export(org_obj)
                            dst.execute(
                                "UPDATE meta SET v=? WHERE k='organizer'",
                                (json.dumps(cleaned, ensure_ascii=False, separators=(',', ':')),),
                            )
                        except (TypeError, ValueError):
                            pass
                dst.execute(f'DROP TABLE IF EXISTS {META_TABLE}')
                dst.execute(f'CREATE TABLE {META_TABLE} (code TEXT PRIMARY KEY, exported_at TEXT)')
                dst.execute(f'INSERT INTO {META_TABLE} VALUES (?,?)', (pid, man['exportedAt']))
                dst.commit()
                dst.execute('VACUUM')
            z.write(tmp, arc)
            tmp.unlink()
            man['archives'].append({'code': pid, 'file': arc})
        z.writestr(MANIFEST, json.dumps(man, ensure_ascii=False, indent=2))
    return buf.getvalue()


# ---------------------------------------------------------------- 导出 CSV

def build_csv() -> bytes:
    """所有档案按档案码分组，每类记录一张 CSV（首列 code），打成 ZIP。"""
    snapshots: dict[str, dict[str, Any]] = {}
    man = _manifest(FORMAT_CSV)
    for m in hf.profiles():
        pid = m['id']
        if not valid_profile_id(pid):
            continue
        with profile_context(pid):
            snap = hs.get_all()
        snap.pop('export', None)
        snap.pop('profileOverrides', None)
        if 'organizer' in snap:
            snap['organizer'] = _sanitize_organizer_for_export(snap['organizer'])
        snapshots[pid] = snap
        man['archives'].append({'code': pid, 'counts': _counts(snap)})

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        # 档案清单：只有档案码，无姓名/关系
        _write_csv(z, 'archives.csv', [
            {'code': pid} for pid in snapshots
        ], ['code'])

        for key, name in LIST_TABLES:
            rows: list[dict] = []
            types: dict[str, str] = {}
            for pid, snap in snapshots.items():
                for row in (snap.get(key) or []):
                    out = {'code': pid}
                    for k, v in row.items():
                        if k == 'code' or (key, k) in {('reports', 'file'), ('dietDays', 'photo')}:
                            continue
                        out[k] = json.dumps(v, ensure_ascii=False)
                        types[k] = 'json'
                    rows.append(out)
            if not rows:
                continue
            columns = ['code']
            for r in rows:
                for k in r:
                    if k not in columns:
                        columns.append(k)
            _write_csv(z, name, rows, columns)
            man.setdefault('tables', {})[key] = {
                'file': name, 'kind': 'list', 'columns': columns, 'types': types,
                'encoding': 'json-cells',
            }

        for key, name in DICT_TABLES:
            rows = []
            for pid, snap in snapshots.items():
                for k, v in (snap.get(key) or {}).items():
                    rows.append({
                        'code': pid, 'key': k,
                        'value': json.dumps(v, ensure_ascii=False),
                    })
            if not rows:
                continue
            _write_csv(z, name, rows, ['code', 'key', 'value'])
            man.setdefault('tables', {})[key] = {
                'file': name, 'kind': 'dict', 'columns': ['code', 'key', 'value'],
            }

        z.writestr(MANIFEST, json.dumps(man, ensure_ascii=False, indent=2))
    return buf.getvalue()


# ---------------------------------------------------------------- 解析

HEALTH_TABLES = {
    'labs', 'reports', 'weights', 'body', 'allergy', 'family_history', 'surgery',
    'visit', 'medication', 'vitals', 'symptom', 'diet_day', 'diet_week', 'sleep_log', 'todo_item',
}
PROJECTED_TABLES = HEALTH_TABLES | {
    'schema_version', 'health_observation', 'visit_reports', 'todo', 'meta', 'issue_status', 'profile_override',
}


def _read_only(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA trusted_schema=OFF')
    return connection


def _payload_from_db_bytes(raw: bytes, imports: Path) -> tuple[dict[str, str], dict[str, Any]]:
    import health_schema

    imports.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=imports) as directory:
        tmp = Path(directory) / 'upload.db'
        tmp.write_bytes(raw)
        with closing(_read_only(tmp)) as connection:
            schema = connection.execute('SELECT name, type, sql FROM sqlite_schema').fetchall()
            tables = {row['name'] for row in schema if row['type'] == 'table'}
            if any((row['sql'] or '').upper().startswith('CREATE VIRTUAL') for row in schema):
                raise ValueError('SQLite 档案包不支持虚拟表')
            if any(row['type'] == 'view' and row['name'].lower() in PROJECTED_TABLES for row in schema):
                raise ValueError('SQLite 档案包以视图替代了数据表')
            if not health_schema.is_current(connection):
                raise LegacyPackageError('旧版 SQLite 档案包须先离线升级后再导入')
            health_schema.require_current(connection)
            if not tables.intersection(HEALTH_TABLES):
                raise ValueError('SQLite 文件中没有健康档案表')
            meta = {}
            if META_TABLE in tables:
                row = connection.execute(f'SELECT code, exported_at FROM {META_TABLE} LIMIT 1').fetchone()
                if row:
                    meta = {'code': row['code'] or '', 'exportedAt': row['exported_at'] or ''}
            # 只接受当前模型，上传副本只读解析，不做任何迁移或写入。
            payload = hs.get_all(database=tmp, connection=connection, profile_links=False)
        payload.pop('export', None)
        _drop_attachment_urls(payload)
        if META_TABLE in tables or 'profile_override' not in tables:
            payload.pop('profileOverrides', None)
        return meta, payload


def _csv_value(raw: str, tag: str) -> Any:
    if raw == '':
        return None if tag == 'num' else ''
    if tag == 'json':
        try:
            return json.loads(raw)
        except Exception:  # noqa: BLE001
            return raw
    if tag == 'num':
        try:
            return float(raw) if ('.' in raw or 'e' in raw.lower()) else int(raw)
        except ValueError:
            return raw
    return raw


def _payload_from_csv(z: zipfile.ZipFile, man: dict, code: str) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    for key, info in (man.get('tables') or {}).items():
        if key not in ALL_KEYS or not isinstance(info, dict):
            continue
        try:
            text = z.read(info['file']).decode('utf-8-sig')
        except KeyError:
            continue
        rows = [r for r in csv.DictReader(io.StringIO(text)) if r.get('code') == code]
        if info.get('kind') == 'dict':
            values: dict[str, Any] = {}
            for r in rows:
                try:
                    values[r.get('key', '')] = json.loads(r.get('value') or 'null')
                except Exception:  # noqa: BLE001
                    values[r.get('key', '')] = r.get('value', '')
            payload[key] = values
            continue
        types = info.get('types') or {}
        if not isinstance(types, dict):
            raise ValueError('CSV 字段类型无效')
        out: list[dict[str, Any]] = []
        for r in rows:
            if info.get('encoding') == 'json-cells':
                out.append({k: json.loads(v) for k, v in r.items() if k != 'code' and v})
            else:
                out.append({
                    k: _csv_value(v or '', types.get(k, 'str'))
                    for k, v in r.items() if k != 'code'
                })
        payload[key] = out
    for k in ALL_KEYS:
        if k == 'profileOverrides':
            continue
        payload.setdefault(k, {} if k in DICT_KEYS else [])
    _drop_attachment_urls(payload)
    return payload


def _drop_attachment_urls(payload: dict[str, Any]) -> None:
    """标准包不含原件，来源成员的路径不能带入目标档案。"""
    for key, field in (('reports', 'file'), ('dietDays', 'photo')):
        for row in payload.get(key) or []:
            row.pop(field, None)


def _check_attachment_scope(value) -> None:
    if not isinstance(value, str) or not hs.FILE_URL.fullmatch(value):
        return
    _, _, member = value.partition("?profile=")
    if member and member != hs._profile_scope.get():
        raise ValueError("附件链接不属于当前成员")


def replace_reports(rows: list[dict]):
    for row in rows:
        _check_attachment_scope(row.get("file"))
    return hs.replace_reports(rows)


def replace_diet_days(rows: list[dict]):
    for row in rows:
        photo = row.get("photo")
        if isinstance(photo, str) and photo.lstrip().startswith("{"):
            photo = json.loads(photo)
        values = photo.values() if isinstance(photo, dict) else [photo]
        for value in values:
            _check_attachment_scope(value)
    return hs.replace_diet_days(rows)


def parse_package(raw: bytes, kind: str, imports: Path) -> list[dict[str, Any]]:
    """解析上传包，返回 [{code, payload}, ...]，不写库。"""
    if kind not in (FORMAT_SQLITE, FORMAT_CSV):
        raise ValueError('不支持的文件格式')
    if kind == FORMAT_SQLITE and not zipfile.is_zipfile(io.BytesIO(raw)):
        meta, payload = _payload_from_db_bytes(raw, imports)
        return [{'code': meta.get('code') or '', 'payload': payload}]

    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        manifest = json.loads(z.read(MANIFEST))
        if (
            not isinstance(manifest, dict) or manifest.get('kind') != kind
            or not isinstance(manifest.get('archives'), list)
            or not isinstance(manifest.get('tables', {}), dict)
        ):
            raise ValueError('档案包清单格式无效')
        items = []
        for archive in manifest['archives']:
            if not isinstance(archive, dict):
                raise ValueError('档案包清单格式无效')
            code = str(archive.get('code') or '')
            if kind == FORMAT_SQLITE:
                meta, payload = _payload_from_db_bytes(z.read(archive['file']), imports)
                code = code or meta.get('code', '')
            else:
                payload = _payload_from_csv(z, manifest, code)
            items.append({'code': code, 'payload': payload})
        return items


def attachment_summary(snapshot: dict[str, Any]) -> dict[str, int]:
    """当前档案里会被标准包覆盖影响的附件关联数（报告附件、饮食照片）。"""
    reports = sum(
        1 for row in snapshot.get('reports') or []
        if isinstance(row, dict) and isinstance(row.get('file'), str) and row['file'].strip()
    )
    diet = 0
    for day in snapshot.get('dietDays') or []:
        if not isinstance(day, dict):
            continue
        photo = day.get('photo')
        values: list[Any] = []
        if isinstance(photo, dict):
            values = list(photo.values())
        elif isinstance(photo, str) and photo.strip():
            if photo.lstrip().startswith('{'):
                try:
                    parsed = json.loads(photo)
                except ValueError:
                    parsed = None
                values = list(parsed.values()) if isinstance(parsed, dict) else [photo]
            else:
                values = [photo]
        diet += sum(1 for value in values if isinstance(value, str) and value.strip())
    return {'reports': reports, 'dietDays': diet, 'total': reports + diet}


def existing_members() -> list[dict[str, Any]]:
    """现有成员预览：当前版本与当前附件数，供覆盖前核对与提醒。"""
    members: list[dict[str, Any]] = []
    for profile in hf.profiles():
        pid = profile.get('id')
        if not valid_profile_id(pid):
            continue
        try:
            with profile_context(pid), connect() as connection:
                connection.execute('BEGIN')
                snapshot = hs.get_all(connection=connection)
                version = snapshot_version(connection, snapshot)
                attachments = attachment_summary(snapshot)
        except Exception:  # noqa: BLE001
            continue
        members.append({
            'code': pid,
            'name': profile.get('name') or '',
            'relation': profile.get('relation') or '',
            'snapshotVersion': version,
            'attachmentCount': attachments['total'],
            'attachments': attachments,
        })
    return members


def preview(raw: bytes, kind: str, imports: Path) -> dict[str, Any]:
    items = parse_package(raw, kind, imports)
    codes = [item['code'] for item in items]
    if len(set(codes)) != len(codes):
        raise MappingError('包内来源档案码重复')
    return {
        'format': kind,
        'codeLabel': CODE_LABEL,
        'archives': [
            {'code': i['code'], 'counts': _counts(i['payload'])}
            for i in items
        ],
        'members': existing_members(),
    }


# ---------------------------------------------------------------- 落库

def replace_snapshot(payload: dict[str, Any]) -> None:
    """以调用方的成员写事务替换兼容视图，先写被引用的记录。"""
    if not any(key in payload for key in ALL_KEYS if key != 'organizer'):
        raise ValueError('备份没有档案记录字段')
    for key in ALL_KEYS:
        value = payload.get(key)
        if value is None:
            continue
        if key in DICT_KEYS:
            if not isinstance(value, dict):
                raise ValueError('备份对象格式无效')
        elif not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            raise ValueError('备份记录列表格式无效')
    replace_reports(payload.get('reports') or [])
    labs = [r if r.get('id') else {**r, 'id': f"lab-{uuid4().hex}"} for r in payload.get('labs') or []]
    hs.replace_labs(labs)
    hs.replace_state(payload.get('weights') or [], payload.get('done') or {}, payload.get('body'))
    for key, fn in (
        ('vitals', hs.replace_vitals), ('symptoms', hs.replace_symptoms),
        ('dietDays', replace_diet_days), ('dietWeeks', hs.replace_diet_weeks),
        ('sleepLogs', hs.replace_sleep_logs),
    ):
        if key in payload:
            fn(payload.get(key) or [])
    for key, fn in (
        ('issueStatus', hs.replace_issue_status),
        ('profileOverrides', hs.replace_profile_overrides),
        ('organizer', hs.replace_organizer),
    ):
        if key in payload:
            fn(payload.get(key) or {})
    hist = {k: payload[k] for k in
            ('allergies', 'familyHistory', 'surgeries', 'visits', 'medications')
            if k in payload}
    if hist:
        hs.replace_history(hist)
    if 'todoItems' in payload:
        hs.replace_todo_items(payload.get('todoItems') or [])


def _row_key(key: str, row: dict[str, Any]) -> str | None:
    if row.get('id'):
        return 'id:' + str(row['id'])
    if key == 'labs':
        return None
    return json.dumps(row, sort_keys=True, ensure_ascii=False, default=str)


def _list_key(row: Any) -> str:
    if isinstance(row, dict) and row.get('id') not in (None, ''):
        return 'id:' + str(row['id'])
    return json.dumps(row, sort_keys=True, ensure_ascii=False, default=str)


def _merge_by_id(target: list, incoming: list) -> list:
    """按 id 合并数组：保留目标同 id 记录，不覆盖，追加来源新记录。"""
    rows = list(target)
    seen = {_list_key(r) for r in rows}
    for r in incoming:
        k = _list_key(r)
        if k in seen:
            continue
        rows.append(r)
        seen.add(k)
    return rows


def _merge(current: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """合并模式：按既有去重键跳过重复，不覆盖目标里已有的记录。"""
    out: dict[str, Any] = {}
    for key in ALL_KEYS:
        cur, inc = current.get(key), incoming.get(key)
        if key in DICT_KEYS:
            merged = dict(cur or {})
            for k, v in (inc or {}).items():
                if (
                    key == 'organizer' and k in ('themes', 'medEvents', 'followUps', 'inbox')
                    and isinstance(merged.get(k), list) and isinstance(v, list)
                ):
                    merged[k] = _merge_by_id(merged[k], v)
                elif (
                    key == 'organizer' and k == 'medMeta'
                    and isinstance(merged.get(k), dict) and isinstance(v, dict)
                ):
                    sub = dict(merged[k])
                    for mk, mv in v.items():
                        sub.setdefault(mk, mv)
                    merged[k] = sub
                elif (
                    key == 'organizer' and k == 'medCheckins'
                    and isinstance(merged.get(k), dict) and isinstance(v, dict)
                ):
                    sub = dict(merged[k])
                    for mk, mv in v.items():
                        if isinstance(sub.get(mk), list) and isinstance(mv, list):
                            seen_days = list(sub[mk])
                            for d in mv:
                                if d not in seen_days:
                                    seen_days.append(d)
                            sub[mk] = seen_days
                        else:
                            sub.setdefault(mk, mv)
                    merged[k] = sub
                else:
                    merged.setdefault(k, v)
            out[key] = merged
            continue
        merged_rows = list(cur or [])
        seen = {identity for r in merged_rows if (identity := _row_key(key, r)) is not None}
        for r in (inc or []):
            k = _row_key(key, r)
            if k is not None and k in seen:
                continue
            merged_rows.append(r)
            if k is not None:
                seen.add(k)
        out[key] = merged_rows
    return out


def _ensure_member(code: str, name: str, relation: str = '') -> dict[str, Any]:
    """按显式映射创建目标，已有成员保留原称呼和关系。"""
    existing = hf.member(code)
    if existing:
        return existing
    return hf.save_member({'name': name, 'relation': relation}, new_id=code)


def apply_import(
    raw: bytes, kind: str, mappings: list[dict], mode: str, imports: Path,
    *, request=None, target_versions: dict[str, str] | None = None,
) -> dict[str, Any]:
    """按「来源档案码 → 目标档案码」落库。

    目标档案码：
    - 已存在的档案码：直接落到该档案；
    - 新档案码（附 targetName）：先创建档案再落库。
    导出包匿名，故来源只认档案码，绝不从包里读取姓名。
    覆盖现有成员前必须提供预览版本，校验全部目标后再逐个生成写前历史；
    任一目标版本不符或写前历史无法保存时，整体停止覆盖。
    """
    items = parse_package(raw, kind, imports)
    by_code = {i['code']: i for i in items}
    if len(by_code) != len(items):
        raise MappingError('包内来源档案码重复')
    if mode not in ('merge', 'replace'):
        raise MappingError('导入模式只能是 merge 或 replace')
    if target_versions is None:
        target_versions = {}
    if not isinstance(target_versions, dict):
        raise MappingError('目标成员版本格式不正确')
    pending = []
    seen_sources: set[str] = set()
    seen_targets: set[str] = set()
    for mp in mappings:
        if not isinstance(mp, dict):
            raise MappingError('档案码映射格式不正确')
        source_code = str(mp.get('sourceCode') or '')
        source = by_code.get(source_code)
        if not source:
            raise MappingError('包内没有指定的来源档案码')
        if source_code in seen_sources:
            raise MappingError('同一来源档案码不能重复映射')
        seen_sources.add(source_code)
        target = str(mp.get('targetCode') or '').strip()
        if not valid_profile_id(target):
            raise MappingError('目标档案码须由英文字母、数字、下划线或连字符组成')
        folded = target.casefold()
        if folded in seen_targets:
            raise MappingError('多个来源档案不能映射到同一目标成员')
        seen_targets.add(folded)
        name = str(mp.get('targetName') or '').strip()
        relation = str(mp.get('targetRelation') or '').strip()
        existing = bool(hf.member(target))
        if not existing and (not name or len(name) > 60 or len(relation) > 40):
            raise MappingError('请填写新档案称呼（最多 60 字）和关系（最多 40 字）')
        expected_raw = target_versions.get(target)
        if expected_raw is None and mp.get('expectedVersion') is not None:
            expected_raw = mp.get('expectedVersion')
        expected = ''
        if expected_raw is not None:
            if not isinstance(expected_raw, str) or not expected_raw.strip():
                raise MappingError('目标成员版本格式不正确')
            expected = expected_raw.strip()
        if mode == 'replace' and existing and not expected:
            raise MappingError('覆盖现有成员前须先读取导出包预览并核对所有目标成员版本')
        pending.append({
            'source': source, 'target': target, 'name': name,
            'relation': relation, 'existing': existing, 'expected': expected,
        })

    results = []
    points: dict[str, dict] = {}
    written: set[str] = set()
    from .routers import recovery as recovery_api
    with hs._db_lock:
        for item in pending:
            item['existing'] = bool(hf.member(item['target']))
            if mode == 'replace' and item['existing'] and not item['expected']:
                raise MappingError('覆盖现有成员前须先读取导出包预览并核对所有目标成员版本')
        try:
            # 先核对所有目标版本并为各已有目标生成写前历史，全部成功后才开始写入。
            for item in pending:
                if not item['existing']:
                    continue
                if mode != 'replace' and not item['expected']:
                    continue
                target = item['target']
                if mode == 'replace' and request is None:
                    raise HistoryUnavailable('无法创建写前回退点，本次覆盖未执行')
                with profile_context(target), hs.write_transaction() as connection:
                    current = snapshot_version(connection, hs.get_all(connection=connection))
                    if item['expected'] and current != item['expected']:
                        raise ImportConflict('目标成员档案已更新，请重新读取导出包预览后再导入')
                    if mode == 'replace':
                        point = recovery_api.save_before_write(
                            request, target, connection, 'POST /api/import/standard', required=True,
                        )
                        if point is None:
                            raise HistoryUnavailable('无法创建写前回退点，本次覆盖未执行')
                        points[target] = point
            for item in pending:
                source, target = item['source'], item['target']
                name, relation = item['name'], item['relation']
                if not item['existing']:
                    if hf.member(target):
                        raise ImportConflict('目标成员档案已更新，请重新读取导出包预览后再导入')
                    _ensure_member(target, name, relation)
                with profile_context(target), hs.write_transaction() as c:
                    payload = source['payload']
                    if item['existing'] and item['expected']:
                        if snapshot_version(c, hs.get_all(connection=c)) != item['expected']:
                            raise ImportConflict('目标成员档案已更新，请重新读取导出包预览后再导入')
                    if mode == 'merge':
                        payload = _merge(hs.get_all(connection=c), payload)
                    elif item['existing'] and target not in points:
                        raise HistoryUnavailable('无法创建写前回退点，本次覆盖未执行')
                    replace_snapshot(payload)
                    advance_snapshot(c)
                written.add(target)
                info = hf.member(target) or {}
                results.append({
                    'sourceCode': source['code'], 'targetCode': target,
                    'targetName': info.get('name') or target,
                    'counts': _counts(source['payload']),
                })
        except BaseException:
            for target, point in points.items():
                if target not in written:
                    recovery_api.discard(point)
            raise
    return {'ok': True, 'mode': mode, 'results': results}

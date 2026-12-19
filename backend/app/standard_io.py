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
import re
import sqlite3
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any

import health_features as hf
import health_server as hs

from . import legacy
from .deps import profile_context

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
]
ALL_KEYS = [k for k, _ in LIST_TABLES + DICT_TABLES]
DICT_KEYS = {k for k, _ in DICT_TABLES}


def _safe_name(value: str) -> str:
    return re.sub(r'[^A-Za-z0-9_.-]', '_', str(value)).strip('_.') or 'code'


def _temp_db_path() -> Path:
    """临时库落在应用自己的数据目录内，不依赖系统临时目录（云端/受限环境更稳）。"""
    parent = Path(hs.DB_PATH).parent
    parent.mkdir(parents=True, exist_ok=True)
    return parent / ('_stdio_' + uuid.uuid4().hex + '.db')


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

def build_sqlite() -> bytes:
    """每个档案一份 SQLite 备份库，打成 ZIP；只写档案码。"""
    buf = io.BytesIO()
    man = _manifest(FORMAT_SQLITE)
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for m in hf.profiles():
            pid = m['id']
            with profile_context(pid):
                source = hs.db_path()
            if not source.is_file():
                continue
            tmp = _temp_db_path()
            arc = f'archives/{_safe_name(pid)}.db'
            try:
                src = sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)
                dst = sqlite3.connect(str(tmp))
                try:
                    src.backup(dst)
                    # 只写档案码与导出时间，绝不写 name / relation
                    dst.execute(
                        f'CREATE TABLE IF NOT EXISTS {META_TABLE} '
                        '(code TEXT PRIMARY KEY, exported_at TEXT)'
                    )
                    dst.execute(
                        f'INSERT OR REPLACE INTO {META_TABLE} VALUES (?,?)',
                        (pid, man['exportedAt']),
                    )
                    dst.commit()
                finally:
                    dst.close()
                    src.close()
                z.write(tmp, arc)
            finally:
                tmp.unlink(missing_ok=True)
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
        with profile_context(pid):
            snap = hs.get_all()
        snap.pop('export', None)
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
                        if isinstance(v, (dict, list)):
                            out[k] = json.dumps(v, ensure_ascii=False)
                            tag = 'json'
                        elif isinstance(v, bool) or v is None or isinstance(v, str):
                            out[k] = '' if v is None else v
                            tag = 'str'
                        else:
                            out[k] = v
                            tag = 'num'
                        if tag == 'num' or k not in types:
                            types[k] = tag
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

def _payload_from_db_bytes(raw: bytes) -> tuple[dict[str, str], dict[str, Any]]:
    tmp = _temp_db_path()
    tmp.write_bytes(raw)
    meta: dict[str, str] = {}
    try:
        try:
            c = sqlite3.connect(str(tmp))
            try:
                row = c.execute(
                    f'SELECT code,exported_at FROM {META_TABLE} LIMIT 1'
                ).fetchone()
            finally:
                c.close()
            if row:
                meta = {'code': row[0] or '', 'exportedAt': row[1] or ''}
        except sqlite3.DatabaseError:
            meta = {}

        old_db = hs.DB_PATH
        token = None
        try:
            with hs._db_lock:
                hs.DB_PATH = tmp
                token = hs._profile_scope.set('default')
                payload = hs.get_all()
        finally:
            if token is not None:
                hs._profile_scope.reset(token)
            hs.DB_PATH = old_db
        payload.pop('export', None)
        return meta, payload
    finally:
        tmp.unlink(missing_ok=True)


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
        out: list[dict[str, Any]] = []
        for r in rows:
            out.append({
                k: _csv_value(v or '', types.get(k, 'str'))
                for k, v in r.items() if k != 'code'
            })
        payload[key] = out
    for k in ALL_KEYS:
        payload.setdefault(k, {} if k in DICT_KEYS else [])
    return payload


def parse_package(raw: bytes, kind: str) -> list[dict[str, Any]]:
    """解析上传包，返回 [{code, payload}, ...]，不写库。"""
    if kind == FORMAT_SQLITE:
        if not zipfile.is_zipfile(io.BytesIO(raw)):
            meta, payload = _payload_from_db_bytes(raw)
            return [{'code': meta.get('code') or '', 'payload': payload}]
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            man = json.loads(z.read(MANIFEST).decode('utf-8'))
            items = []
            for a in man.get('archives', []):
                meta, payload = _payload_from_db_bytes(z.read(a['file']))
                items.append({
                    'code': a.get('code') or meta.get('code') or '',
                    'payload': payload,
                })
            return items
    if kind == FORMAT_CSV:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            man = json.loads(z.read(MANIFEST).decode('utf-8'))
            return [
                {'code': a.get('code') or '',
                 'payload': _payload_from_csv(z, man, a.get('code') or '')}
                for a in man.get('archives', [])
            ]
    raise ValueError('不支持的格式：' + str(kind))


def preview(raw: bytes, kind: str) -> dict[str, Any]:
    items = parse_package(raw, kind)
    return {
        'format': kind,
        'codeLabel': CODE_LABEL,
        'archives': [
            {'code': i['code'], 'counts': _counts(i['payload'])}
            for i in items
        ],
    }


# ---------------------------------------------------------------- 落库

def _replace(payload: dict[str, Any]) -> None:
    """与 /api/import 相同的整表替换路径。"""
    legacy.replace_labs(payload.get('labs') or [])
    legacy.replace_reports(payload.get('reports') or [])
    legacy.replace_state(payload.get('weights') or [], payload.get('done') or {}, payload.get('body'))
    for key, fn in (
        ('vitals', legacy.replace_vitals), ('symptoms', legacy.replace_symptoms),
        ('dietDays', legacy.replace_diet_days), ('dietWeeks', legacy.replace_diet_weeks),
        ('sleepLogs', legacy.replace_sleep_logs), ('todoItems', legacy.replace_todo_items),
    ):
        if key in payload:
            fn(payload.get(key) or [])
    for key, fn in (
        ('issueStatus', legacy.replace_issue_status),
        ('profileOverrides', legacy.replace_profile_overrides),
    ):
        if key in payload:
            fn(payload.get(key) or {})
    hist = {k: payload[k] for k in
            ('allergies', 'familyHistory', 'surgeries', 'visits', 'medications')
            if k in payload}
    if hist:
        legacy.replace_history(hist)


def _row_key(key: str, row: dict[str, Any]) -> str:
    if key == 'labs':
        return '|'.join(str(row.get(k) or '') for k in ('date', 'category', 'name', 'unit'))
    if key == 'reports':
        return 'id:' + str(row.get('id') or '') + '|date:' + str(row.get('date') or '') \
            + '|title:' + str(row.get('title') or '')
    if row.get('id'):
        return 'id:' + str(row['id'])
    return json.dumps(row, sort_keys=True, ensure_ascii=False, default=str)


def _merge(current: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """合并模式：按既有去重键跳过重复，不覆盖目标里已有的记录。"""
    out: dict[str, Any] = {}
    for key in ALL_KEYS:
        cur, inc = current.get(key), incoming.get(key)
        if key in DICT_KEYS:
            merged = dict(cur or {})
            for k, v in (inc or {}).items():
                merged.setdefault(k, v)
            out[key] = merged
            continue
        merged_rows = list(cur or [])
        seen = {_row_key(key, r) for r in merged_rows}
        for r in (inc or []):
            k = _row_key(key, r)
            if k in seen:
                continue
            merged_rows.append(r)
            seen.add(k)
        out[key] = merged_rows
    return out


def _ensure_member(code: str, name: str, relation: str = '') -> dict[str, Any]:
    """按指定档案码新建档案（save_member 不允许自带 id，故在此直建）。"""
    existing = hf.member(code)
    if existing:
        return existing
    with hf.h._db_lock:
        with hf.scope(code):
            hf.h.init_db()
            hf.init_chat()
        with hf.registry() as c:
            c.execute('INSERT INTO members VALUES (?,?,?,?)',
                      (code, name, relation, time.time_ns()))
    return hf.member(code) or {'id': code, 'name': name, 'relation': relation}


def apply_import(raw: bytes, kind: str, mappings: list[dict], mode: str = 'merge') -> dict[str, Any]:
    """按「来源档案码 → 目标档案码」落库。

    目标档案码：
    - 已存在的档案码：直接落到该档案；
    - 新档案码（附 targetName）：先创建档案再落库。
    导出包匿名，故来源只认档案码，绝不从包里读取姓名。
    """
    items = parse_package(raw, kind)
    by_code = {i['code']: i for i in items}
    if mode not in ('merge', 'replace'):
        raise ValueError('导入模式只能是 merge 或 replace')
    results = []
    for mp in mappings:
        if not isinstance(mp, dict):
            raise ValueError('档案码映射格式不正确')
        source = by_code.get(str(mp.get('sourceCode') or ''))
        if not source:
            raise ValueError('包内没有这个档案码：' + str(mp.get('sourceCode') or ''))
        target = str(mp.get('targetCode') or '').strip()
        if not target:
            raise ValueError('请填写目标档案码')
        if not hf.member(target):
            name = str(mp.get('targetName') or '').strip()
            if not name:
                raise ValueError('档案码 ' + target + ' 尚不存在，请填写新档案称呼')
            _ensure_member(target, name, str(mp.get('targetRelation') or ''))
        with profile_context(target):
            if mode == 'replace':
                _replace(source['payload'])
            else:
                current = hs.get_all()
                current.pop('export', None)
                _replace(_merge(current, source['payload']))
        info = hf.member(target) or {}
        results.append({
            'sourceCode': source['code'], 'targetCode': target,
            'targetName': info.get('name') or target,
            'counts': _counts(source['payload']),
        })
    return {'ok': True, 'mode': mode, 'results': results}

"""Offline history-aware migration for health archive SQLite databases.

The caller owns the transaction; nothing in this module commits. Online
services only create or read complete v3 databases, so legacy column repair,
v1/v2 migration, historical relationship backfill and model installation for
old databases live here.
"""
from __future__ import annotations

import sys
from pathlib import Path

_SERVER = Path(__file__).resolve().parent.parent / "server"
if str(_SERVER) not in sys.path:
    sys.path.insert(0, str(_SERVER))

import health_schema as schema  # noqa: E402

LEGACY_VERSION = 2
SCHEMA_VERSION = schema.SCHEMA_VERSION
LAB_COLUMNS = schema.LAB_COLUMNS

LEGACY_COLUMNS = {
    "labs": {"qualitative": "TEXT DEFAULT ''", "flag": "TEXT DEFAULT ''"},
    "weights": dict.fromkeys(("body_fat", "muscle", "bmi", "visceral_fat", "bmr", "bone"), "REAL"),
    "visit": {"revision": "INTEGER NOT NULL DEFAULT 0"},
    "todo_item": dict.fromkeys(("due_date", "follow_type", "visit_id"), "TEXT DEFAULT ''"),
    "medication": dict.fromkeys(("info_date", "source_ref", "to_verify"), "TEXT DEFAULT ''"),
    "diet_day": dict.fromkeys(("photo", "meal", "nutrition"), "TEXT DEFAULT ''"),
}


def _add_columns(connection, table, definitions):
    existing = schema._columns(connection, table)
    for column, definition in definitions.items():
        if column not in existing:
            connection.execute(f'ALTER TABLE "{table}" ADD COLUMN "{column}" {definition}')


def ensure_legacy(connection):
    """Maintain the pre-037 service schema without activating the new model."""
    schema._require_transaction(connection)
    version = schema._version(connection)
    if version > SCHEMA_VERSION:
        raise ValueError("health schema is newer than this service")
    if version == SCHEMA_VERSION:
        return
    schema._run_ddl(connection, schema.RECORD_DDL)
    for table, definitions in LEGACY_COLUMNS.items():
        _add_columns(connection, table, definitions)
    if version < LEGACY_VERSION:
        connection.execute("""
            INSERT OR IGNORE INTO visit_reports (visit_id, report_id, created_at)
            SELECT v.id, TRIM(v.report_id), COALESCE(v.created_at, 0)
            FROM visit v JOIN reports r ON r.id = TRIM(v.report_id)
            WHERE NOT EXISTS (SELECT 1 FROM visit_reports vr WHERE vr.visit_id=v.id)
        """)
        schema._set_version(connection, LEGACY_VERSION)


def _repair_links(connection):
    # Run after audit triggers are installed so unusable historical links remain traceable.
    connection.execute("""
        DELETE FROM visit_reports
        WHERE NOT EXISTS (SELECT 1 FROM visit WHERE id=visit_reports.visit_id)
           OR NOT EXISTS (SELECT 1 FROM reports WHERE id=visit_reports.report_id)
    """)
    connection.execute(f"UPDATE visit SET report_id={schema._primary_report('visit.id')} "
                       f"WHERE report_id IS NOT {schema._primary_report('visit.id')}")
    connection.execute("""
        UPDATE labs SET extensions_json=json_set(extensions_json,'$.legacyReportId',report_id),report_id=''
        WHERE NULLIF(report_id,'') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM reports WHERE id=labs.report_id)
    """)
    for table in ("medication", "todo_item"):
        connection.execute(f"""
            UPDATE {table} SET visit_id=''
            WHERE NULLIF(visit_id,'') IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM visit WHERE id={table}.visit_id)
        """)


def upgrade(connection):
    """Upgrade and backfill a database inside the caller's transaction."""
    schema._require_transaction(connection)
    if schema.is_current(connection):
        return
    ensure_legacy(connection)
    # Only the registry database owns a members table. Early registries can
    # contain just id and name, while both application entry points need four fields.
    if schema._columns(connection, "members"):
        _add_columns(connection, "members", {"relation": "TEXT", "created_at": "INTEGER"})
    _add_columns(connection, "labs", schema.LAB_COLUMNS)
    if schema._columns(connection, "ai_chat"):
        _add_columns(connection, "ai_chat", {"model": "TEXT DEFAULT ''"})
    schema.install_model(connection)
    _repair_links(connection)


def is_current(connection):
    return schema.is_current(connection)


def validate(connection):
    return schema.validate(connection)


def list_observations(connection):
    """Read normalized observations without writes, including pre-upgrade databases."""
    if schema.is_current(connection):
        return schema.list_observations(connection)
    projection = schema._projection(connection)
    if not projection:
        return []
    columns = ",".join(schema.OBSERVATION_COLUMNS)
    prefix = f"WITH legacy ({columns}) AS ({projection}) "
    return schema._observations(connection, "legacy", prefix)

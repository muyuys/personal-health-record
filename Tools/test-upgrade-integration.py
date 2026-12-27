"""Exercise the real model and offline utility together on two synthetic pre-037 databases."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import health_upgrade as tool


class UpgradeIntegration(unittest.TestCase):
    def test_roundtrip(self):
        with patch.dict(os.environ), TemporaryDirectory() as directory:
            for name in ("HEALTH_CONFIG", "HEALTH_DB_PATH"):
                os.environ.pop(name, None)
            schema = tool.schema_module()
            root = Path(directory).resolve()

            def workspace(name):
                config = root / (name + ".toml")
                config.write_text(f'[workspace]\nid="sample"\nname="sample"\nroot="{name}"\n', encoding="utf8")
                return tool.config_workspace(config)

            source, target = workspace("original"), workspace("restored")
            for pid, number in [("default", 0), ("p_sample", 23)]:
                path = source.member_db_path(pid)
                path.parent.mkdir(parents=True, exist_ok=True)
                with closing(sqlite3.connect(path)) as db, db:
                    db.executescript("""
                        CREATE TABLE reports(id TEXT PRIMARY KEY,date TEXT NOT NULL,title TEXT NOT NULL,
                            panel TEXT,specimen TEXT,hospital TEXT,note TEXT,file TEXT,created_at INTEGER);
                        CREATE TABLE labs(id TEXT PRIMARY KEY,date TEXT NOT NULL,category TEXT NOT NULL,
                            name TEXT NOT NULL,value REAL NOT NULL,unit TEXT NOT NULL,low REAL,high REAL,
                            source TEXT,note TEXT,report_id TEXT,qualitative TEXT,flag TEXT);
                        CREATE TABLE schema_version(v INTEGER NOT NULL);
                        INSERT INTO schema_version VALUES(2);
                    """)
                    if pid == "default":
                        db.executescript("""
                            CREATE TABLE members(id TEXT PRIMARY KEY,name TEXT NOT NULL);
                            INSERT INTO members VALUES ('default','A'),('p_sample','B');
                        """)
                    for rid, value in [("one", number), ("two", 42)]:
                        db.execute("INSERT INTO reports(id,date,title) VALUES (?,'2020-06-01','sample')", (rid,))
                        db.execute("""INSERT INTO labs(id,date,category,name,value,unit,report_id)
                                      VALUES (?,'2020-06-01','test','sample',?,'mg',?)""", (rid, value, rid))

            tool.inspect(source, schema)
            folder = tool.backup_path(source, "baseline")
            self.assertTrue(tool.apply_upgrade(source, schema, folder))
            self.assertFalse(tool.apply_upgrade(source, schema, tool.backup_path(source, "second")))
            tool.restore(source, target, folder, True)
            for pid, number in [("default", 0), ("p_sample", 23)]:
                for ws in (source, target):
                    with closing(sqlite3.connect(ws.member_db_path(pid).as_uri()+"?mode=ro", uri=True)) as db:
                        self.assertEqual(schema.is_current(db), ws == source)
                        self.assertEqual(db.execute("SELECT value FROM labs ORDER BY id").fetchall(),
                                         [(number,), (42,)])
                        if ws == source:
                            self.assertEqual(schema.validate(db), [])
                            rows = schema.list_observations(db)
                            self.assertEqual(len(rows), 2)
                            self.assertEqual({r["reportId"]: r["value"] for r in rows},
                                             {"one": number, "two": 42})


if __name__ == "__main__":
    unittest.main()

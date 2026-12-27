"""Task 036 regression using temporary TOML files and synthetic data only."""

from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parent


class HealthDataTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="health-data-test-")
        self.addCleanup(temp.cleanup)
        self.tmp = Path(temp.name)
        self.env = os.environ.copy()
        self.env.pop("HEALTH_CONFIG", None)
        self.env.pop("HEALTH_DB_PATH", None)
        self.env["PYTHONIOENCODING"] = "utf-8"
        self.target = self.tmp / "外部 档案"
        self.db = self.target / "db" / "family.sqlite"
        self.config = self.tmp / "外部 配置.toml"
        self.config.write_text(
            '[runtime]\nadapter = "local"\n'
            '[workspace]\nid = "sample"\nname = "临时样本"\n'
            f'root = {json.dumps(self.target.as_posix(), ensure_ascii=False)}\n'
            '[database]\nprovider = "sqlite"\npath = "db/family.sqlite"\n'
            '[storage]\nprovider = "filesystem"\ndocuments = "notes"\noriginals = "media"\n'
            'backups = "snapshots"\nexports = "outgoing"\nimports = "incoming"\n',
            encoding="utf-8",
        )
        self.source = self.tmp / "旧 工程"

    def call(self, script, *args, success=True, configured=True):
        env = self.env.copy()
        if configured:
            env["HEALTH_CONFIG"] = self.config.name
        result = subprocess.run(
            [sys.executable, str(TOOLS / script), *map(str, args)],
            env=env, cwd=self.tmp, capture_output=True, text=True, encoding="utf-8", timeout=15,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result

    def data(self, *args, **kwargs):
        return self.call("health_data.py", *args, **kwargs)

    def old_file(self, relative, content=b"synthetic"):
        path = self.source / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def old_db(self, relative="data/health.db", value="sample"):
        path = self.source / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(path)
        connection.execute("CREATE TABLE sample (label TEXT)")
        connection.execute("INSERT INTO sample VALUES (?)", (value,))
        connection.commit()
        return connection

    def rows(self, path):
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as connection:
            return [row[0] for row in connection.execute("SELECT label FROM sample ORDER BY rowid")]

    def test_init_is_explicit_and_never_replaces_existing_data(self):
        self.data("init", "--apply", success=False, configured=False)
        self.data("init")
        self.assertFalse(self.target.exists())
        self.data("init", "--apply")
        with closing(sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True)) as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM labs").fetchone(), (0,))
        before = self.db.read_bytes()
        self.data("init", "--apply", success=False)
        self.assertEqual(self.db.read_bytes(), before)

    def test_invalid_config_fails_even_with_test_database(self):
        alternate = self.tmp / "should-not-exist.db"
        self.env["HEALTH_DB_PATH"] = str(alternate)
        self.config.write_text("invalid [", encoding="utf-8")
        self.data("init", "--apply", success=False)
        self.call("import_xiaomi.py", "--db", alternate, "--dry-run", success=False)
        self.assertFalse(alternate.exists())
        self.assertFalse(self.target.exists())

    def test_migration_copies_wal_members_and_assets(self):
        with closing(self.old_db()) as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA wal_autocheckpoint=0")
            connection.execute("INSERT INTO sample VALUES ('committed in WAL')")
            connection.commit()
            self.assertTrue((self.source / "data/health.db-wal").is_file())
            with closing(self.old_db("data/health_members/p_example/health.db", "member")):
                pass
            with closing(self.old_db("data/backups/health-2026-01-01.db", "backup")):
                pass
            self.old_file("data/health_members/p_example/files/member.png")
            original = self.old_file("data/报告原件/files/example.png")
            self.old_file("private_data/cases/example.md")
            self.old_file("data/照片/photo.jpg")
            self.old_file("data/影像/nested/example.dcm")
            self.old_file("data/小米健康数据/sample.csv")
            self.old_file("data/exports/sample.json")
            self.old_file("data/unclassified/saved.txt")
            self.data("migrate", "--source", self.source)
            self.assertFalse(self.target.exists())
            self.data("migrate", "--source", self.source, "--apply")
            self.assertEqual(self.rows(self.db), ["sample", "committed in WAL"])
            self.assertEqual(self.rows(self.db.parent / "family_members/p_example/health.db"), ["member"])
            self.assertEqual(self.rows(self.target / "snapshots/health-2026-01-01.db"), ["backup"])
            self.assertEqual((self.target / "media/files/example.png").read_bytes(), original.read_bytes())
            self.assertTrue((self.target / "media/照片/photo.jpg").is_file())
            self.assertTrue((self.target / "media/影像/nested/example.dcm").is_file())
            self.assertTrue((self.target / "notes/cases/example.md").is_file())
            self.assertTrue((self.target / "incoming/小米健康数据/sample.csv").is_file())
            self.assertTrue((self.target / "outgoing/sample.json").is_file())
            self.assertTrue((self.target / "incoming/legacy-data/unclassified/saved.txt").is_file())
            self.data("verify", "--source", self.source)
            self.data("migrate", "--source", self.source, "--apply", success=False)
            self.assertEqual(self.rows(self.source / "data/health.db"), ["sample", "committed in WAL"])
            (self.target / "media/files/example.png").write_bytes(b"different")
            self.data("verify", "--source", self.source, success=False)

    def test_verify_detects_changed_values_without_a_row_count_change(self):
        with closing(self.old_db()):
            pass
        self.data("migrate", "--source", self.source, "--apply")
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("DELETE FROM sample")
            db.execute("INSERT INTO sample VALUES ('changed')")
        self.data("verify", "--source", self.source, success=False)

    def test_collision_is_detected_before_any_data_is_copied(self):
        with closing(self.old_db()):
            pass
        self.old_file("data/报告原件/files/collision.png")
        collision = self.target / "media/files/collision.png"
        collision.parent.mkdir(parents=True)
        collision.write_bytes(b"keep")
        self.data("migrate", "--source", self.source, "--apply", success=False)
        self.assertEqual(collision.read_bytes(), b"keep")
        self.assertFalse(self.db.exists())
        self.assertFalse((self.target / "notes").exists())

    def test_corrupt_database_leaves_no_published_files(self):
        self.old_file("data/health.db", b"not a database")
        self.old_file("private_data/cases/example.md")
        self.data("migrate", "--source", self.source, "--apply", success=False)
        self.assertFalse(self.db.exists())
        self.assertFalse((self.target / "notes/cases/example.md").exists())
        self.assertFalse((self.target / ".health-data.lock").exists())

    def test_xiaomi_dry_run_reads_configured_imports_without_writing(self):
        self.data("init", "--apply")
        source = self.target / "incoming/小米健康数据"
        scale = source / "2026-01-01_u123_mi_finess_eco_data_copy"
        fitness = source / "20260101_123_MiFitness_c3_data_copy"
        scale.mkdir(parents=True)
        fitness.mkdir()
        (scale / "2026-01-01_u123_mi_finess_eco_scale_record.csv").write_text("Weight\n")
        for suffix in ("hlth_center_aggregated_fitness_data", "hlth_center_fitness_data", "user_member_profile"):
            (fitness / f"20260101_123_MiFitness_{suffix}.csv").write_text("Key,Time,Value\n")
        before = self.db.read_bytes()
        self.call("import_xiaomi.py", "--dry-run")
        self.assertEqual(self.db.read_bytes(), before)
        unused = self.tmp / "unused.db"
        self.call("import_xiaomi.py", "--db", unused)
        self.assertFalse(unused.exists())
        with closing(sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True)) as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM mi_profile").fetchone(), (0,))


if __name__ == "__main__":
    unittest.main()

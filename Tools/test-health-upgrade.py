"""Exercise the offline tool against temporary multi-member SQLite workspaces."""

from contextlib import closing, redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import health_upgrade as tool


class SampleSchema:
    """Stand-in for the three model interfaces while the model branch is in flight."""

    @staticmethod
    def is_current(connection):
        return bool(connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sample_observation'"
        ).fetchone())

    @staticmethod
    def upgrade(connection):
        connection.execute("CREATE TABLE sample_observation (id TEXT PRIMARY KEY, label TEXT)")
        connection.execute("INSERT INTO sample_observation SELECT id, label FROM labs")

    @staticmethod
    def validate(connection):
        lost = connection.execute("SELECT id,label FROM labs EXCEPT SELECT id,label FROM sample_observation").fetchall()
        return ["缺少回填记录"] if lost else []


class HealthUpgradeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="health-upgrade-test-")
        self.addCleanup(temporary.cleanup)
        self.temp = Path(temporary.name).resolve()
        environment = patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("HEALTH_CONFIG", None)
        os.environ.pop("HEALTH_DB_PATH", None)

        self.source = self.temp / "合成源 档案"
        self.target = self.temp / "合成目标 档案"
        self.config = self.make_config("源", self.source)
        self.target_config = self.make_config("目标", self.target, "another/main.db")
        self.main_db = self.source / "db/family.sqlite"
        self.member_db = self.source / "db/family_members/p_sample/health.db"
        self.make_database(self.main_db, "main")
        self.make_database(self.member_db, "member")
        with closing(sqlite3.connect(self.main_db)) as connection, connection:
            connection.execute("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)")
            connection.executemany("INSERT INTO members VALUES (?,?)", [("default", "A"), ("p_sample", "B")])
        self.backup = self.source / "snaps/synthetic"

    def make_config(self, name, root, db="db/family.sqlite"):
        path = self.temp / f"{name}.toml"
        path.write_text(
            '[workspace]\nid = "synthetic"\nname = "临时档案"\n'
            f'root = {json.dumps(root.as_posix(), ensure_ascii=False)}\n'
            f'[database]\npath = "{db}"\n[storage]\nbackups = "snaps"\n',
            encoding="utf-8",
        )
        return path

    def make_database(self, path, label):
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as connection, connection:
            connection.execute("CREATE TABLE labs (id TEXT PRIMARY KEY, label TEXT)")
            connection.execute("CREATE TABLE reports (id TEXT PRIMARY KEY)")
            connection.execute("INSERT INTO labs VALUES ('same_id', ?)", (label,))

    def call(self, *args, schema=SampleSchema, success=True, config=None):
        output = io.StringIO()
        with (redirect_stdout(output), redirect_stderr(output),
              patch.object(tool, "schema_module", return_value=schema)):
            result = tool.main(["--config", str(config or self.config), *map(str, args)])
        result_text = output.getvalue()
        self.assertEqual(result == 0, success, result_text)
        return result_text

    def apply(self, **kwargs):
        return self.call("upgrade", "--apply", "--backup", self.backup.name, **kwargs)

    def recover(self, *args, **kwargs):
        return self.call("restore", "--backup", self.backup.name, "--target-config", self.target_config,
                         *args, **kwargs)

    def snapshot(self):
        return {path.relative_to(self.source): tool.checksum(path) for path in self.source.rglob("*") if path.is_file()}

    def state(self, path):
        with tool.connect(path, "mode=ro") as connection:
            contents = [row[0] for row in connection.execute("SELECT label FROM labs ORDER BY id")]
            return SampleSchema.is_current(connection), contents

    def test_preflight_reads_wal_and_does_not_modify_files(self):
        with closing(sqlite3.connect(self.main_db)) as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA wal_autocheckpoint=0")
            connection.execute("INSERT INTO members VALUES ('only_in_wal','W')")
            connection.execute("INSERT INTO labs VALUES ('wal', 'from WAL')")
            connection.commit()
            before = self.snapshot()
            self.assertIn("only_in_wal", self.call("upgrade", success=False))
            self.assertEqual(self.snapshot(), before)
            self.make_database(self.source / "db/family_members/only_in_wal/health.db", "third")
            before = self.snapshot()
            self.assertIn("only_in_wal", self.call("upgrade"))
            self.assertEqual(self.snapshot(), before)
            with patch.dict(os.environ, HEALTH_CONFIG=str(self.target_config), HEALTH_DB_PATH=str(self.target / "other.db")):
                self.call("upgrade")
            self.assertEqual(self.snapshot(), before)
            self.assertFalse(self.target.exists())
            self.apply()
            self.assertEqual(self.state(self.backup / "default.sqlite"), (False, ["main", "from WAL"]))
            self.assertEqual(self.state(self.main_db), (True, ["main", "from WAL"]))
        self.call("verify")
        before = self.snapshot()
        self.apply()
        self.assertEqual(self.snapshot(), before)

    def test_wal_without_shm_stays_unchanged(self):
        wal = self.main_db.with_name(self.main_db.name + "-wal")
        shm = self.main_db.with_name(self.main_db.name + "-shm")
        with closing(sqlite3.connect(self.main_db)) as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA wal_autocheckpoint=0")
            connection.execute("INSERT INTO members VALUES ('only_in_wal','W')")
            connection.commit()
            base_bytes, wal_bytes = self.main_db.read_bytes(), wal.read_bytes()
        self.main_db.write_bytes(base_bytes)
        wal.write_bytes(wal_bytes)
        self.assertFalse(shm.exists())
        before = self.snapshot()
        self.assertIn("only_in_wal", self.call("upgrade", success=False))
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(shm.exists())

    def test_upgrade_validation_failure_rolls_back_all_databases(self):
        class BrokenSchema(SampleSchema):
            @staticmethod
            def upgrade(connection):
                SampleSchema.upgrade(connection)
                if connection.execute("SELECT label FROM labs").fetchone()[0] == "member":
                    connection.execute("DELETE FROM sample_observation")

        before = self.snapshot()
        self.assertIn("p_sample", self.apply(schema=BrokenSchema, success=False))
        self.assertEqual(self.state(self.main_db), (False, ["main"]))
        self.assertEqual(self.state(self.member_db), (False, ["member"]))
        self.assertEqual({path: self.snapshot()[path] for path in before}, before)
        self.assertTrue((self.backup / "manifest.json").is_file())
        self.call("verify", success=False)

    def test_contract_rejects_schema_committing_callers_transaction(self):
        class AutocommitSchema(SampleSchema):
            @staticmethod
            def upgrade(connection):
                SampleSchema.upgrade(connection)
                connection.executescript("SELECT 1;")

        self.apply(schema=AutocommitSchema, success=False)
        self.assertEqual(self.state(self.main_db), (False, ["main"]))
        self.assertEqual(self.state(self.member_db), (False, ["member"]))

    def test_commit_failure_restores_already_committed_main(self):
        real_connect = tool.connect
        attempts = []
        main_db = self.main_db

        class CommitFailure(sqlite3.Connection):
            def commit(self):
                attempts.append(self.in_transaction)
                with real_connect(main_db, "mode=ro") as connection:
                    if not SampleSchema.is_current(connection):
                        raise AssertionError("main database was not committed before the injected failure")
                raise sqlite3.OperationalError("synthetic commit failure")

        def connect(path, options):
            if path != self.member_db or options != "mode=rw":
                return real_connect(path, options)
            connection = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, factory=CommitFailure)
            connection.row_factory = sqlite3.Row
            return closing(connection)

        with patch.object(tool, "connect", side_effect=connect):
            result = self.apply(success=False)
        self.assertIn("回滚", result)
        self.assertIn("synthetic commit failure", result)
        self.assertEqual(attempts, [True])
        self.assertEqual(self.state(self.main_db), (False, ["main"]))
        self.assertEqual(self.state(self.member_db), (False, ["member"]))
        self.call("upgrade", "--backup", "retry", "--apply")
        self.call("verify")

    def test_restore_preflight_integrity_and_no_overwrite(self):
        self.apply()
        self.recover()
        self.assertFalse(self.target.exists())
        self.recover("--apply")
        restored_main = self.target / "another/main.db"
        restored_member = self.target / "another/main_members/p_sample/health.db"
        self.assertEqual(self.state(restored_main), (False, ["main"]))
        self.assertEqual(self.state(restored_member), (False, ["member"]))
        self.assertEqual(self.state(self.main_db), (True, ["main"]))
        self.recover("--apply", success=False)
        self.assertEqual(self.state(restored_main), (False, ["main"]))
        self.call("verify")

    def test_verify_detects_current_model_inconsistency_without_writing(self):
        self.apply()
        with closing(sqlite3.connect(self.member_db)) as connection, connection:
            connection.execute("DELETE FROM sample_observation")
        before = self.snapshot()
        self.assertIn("模型校验失败", self.call("verify", success=False))
        self.assertEqual(self.snapshot(), before)

    def test_restore_fails_for_tampering_and_partial_copy_is_retryable(self):
        self.apply()
        entry = self.backup / "p_sample.sqlite"
        backup_bytes = entry.read_bytes()
        entry.write_bytes(backup_bytes + b"damaged")
        self.assertIn("校验失败", self.recover("--apply", success=False))
        self.assertFalse(self.target.exists())
        entry.write_bytes(backup_bytes)

        def broken_copy(original, destination):
            destination.write(original.read(3))
            raise OSError("synthetic disk failure")

        with patch.object(tool.shutil, "copyfileobj", side_effect=broken_copy):
            self.recover("--apply", success=False)
        self.assertFalse(self.target.exists())
        self.recover("--apply")

    def test_reject_path_escape_hardlinks_and_backup_collision(self):
        self.call("upgrade", "--backup", "../outside", "--apply", success=False)
        escape = self.make_config("越界", self.source, "../outside.sqlite")
        self.call("upgrade", config=escape, success=False)
        self.backup.mkdir(parents=True)
        keep = self.backup / "keep.txt"
        keep.write_bytes(b"preserve this")
        self.apply(success=False)
        self.assertEqual(keep.read_bytes(), b"preserve this")
        try:
            os.link(self.member_db, self.temp / "outside-link.db")
        except OSError as exc:
            self.skipTest(f"Filesystem cannot create hardlinks: {exc}")
        self.call("upgrade", success=False)

    def test_restore_rejects_existing_sidecar_and_manifest_traversal(self):
        self.apply()
        path = self.target / "another/main.db-wal"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"preserve this")
        self.recover("--apply", success=False)
        self.assertEqual(path.read_bytes(), b"preserve this")
        manifest = self.backup / "manifest.json"
        data = json.loads(manifest.read_text(encoding="utf-8"))
        data["databases"][1]["member"] = "../outside"
        manifest.write_text(json.dumps(data), encoding="utf-8")
        self.assertIn("成员标识无效", self.recover(success=False))


if __name__ == "__main__":
    unittest.main()

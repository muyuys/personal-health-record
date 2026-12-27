"""Explicit initialization, copy migration and verification for health workspaces."""

import argparse
from contextlib import closing
from dataclasses import dataclass, field
import hashlib
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
import tempfile

from workspace_config import WorkspaceError, require_external_config

DATABASE_SUFFIXES = {".db", ".sqlite", ".sqlite3"}
SQLITE_SIDECARS = ("-wal", "-shm", "-journal")
LEGACY_DB_FILES = {"health.db", *("health.db" + suffix for suffix in SQLITE_SIDECARS)}


def file_status(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"路径含符号链接或目录联接：{path}")
    return info


def require_file(path):
    info = file_status(path)
    if info is None or not stat.S_ISREG(info.st_mode):
        raise ValueError(f"缺少普通文件：{path}")


@dataclass
class CopyPlan:
    directories: set[Path] = field(default_factory=set)
    files: dict[Path, Path] = field(default_factory=dict)

    def add_file(self, source, destination):
        require_file(source)
        if destination in self.files:
            raise ValueError(f"多个源文件指向同一目标：{destination}")
        self.directories.add(destination.parent)
        self.files[destination] = source

    def add_tree(self, source, destination):
        info = file_status(source)
        if info is None:
            return
        if not stat.S_ISDIR(info.st_mode):
            self.add_file(source, destination)
            return
        self.directories.add(destination)
        for child in sorted(source.iterdir()):
            if any(
                child.name.endswith(suffix)
                and (source / child.name[:-len(suffix)]).suffix.lower() in DATABASE_SUFFIXES
                and (source / child.name[:-len(suffix)]).is_file()
                for suffix in SQLITE_SIDECARS
            ):
                continue
            self.add_tree(child, destination / child.name)


def ordered_directories(directories):
    return sorted({parent for directory in directories for parent in (directory, *directory.parents)},
                  key=lambda path: (len(path.parts), path))


def preflight(workspace, plan):
    destinations = {*plan.directories, *plan.files}
    for path in destinations:
        if not path.is_relative_to(workspace.root):
            raise ValueError(f"目标不在配置的数据根目录内：{path}")
    for directory in ordered_directories(plan.directories):
        info = file_status(directory)
        if directory in plan.files or (info and not stat.S_ISDIR(info.st_mode)):
            raise ValueError(f"目标目录已被文件占用：{directory}")
    for path in plan.files:
        candidates = [path]
        if path.suffix.lower() in DATABASE_SUFFIXES or path == workspace.db_path:
            candidates.extend(path.with_name(path.name + suffix) for suffix in SQLITE_SIDECARS)
        for candidate in candidates:
            if file_status(candidate) is not None:
                raise ValueError(f"目标文件已存在：{candidate}")


def target_layout(workspace, server):
    plan = CopyPlan({
        workspace.root, workspace.db_path.parent, workspace.documents, workspace.originals,
        workspace.backups, workspace.exports, workspace.imports, server.image_dir(),
        server.diet_photo_dir(), server._backup_dir(),
    })
    return plan


def migration_plan(workspace, server, source):
    if source.is_relative_to(workspace.root) or workspace.root.is_relative_to(source):
        raise ValueError("旧工程目录与新数据根目录必须相互独立。")
    data = source / "data"
    info = file_status(data)
    if info is None or not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"旧工程目录缺少 data 子目录：{source}")
    plan = target_layout(workspace, server)
    plan.add_file(data / "health.db", workspace.db_path)
    plan.add_tree(source / "private_data", workspace.documents)

    archive = {
        "报告原件": workspace.originals,
        "照片": workspace.originals / "照片",
        "影像": workspace.originals / "影像",
        "diet-photos": server.diet_photo_dir(),
        "backups": server._backup_dir(),
        "exports": workspace.exports,
        "imports": workspace.imports,
        "小米健康数据": workspace.imports / "小米健康数据",
    }
    for child in sorted(data.iterdir()):
        if child.name in LEGACY_DB_FILES:
            continue
        if child.name == "health_members":
            copy_members(plan, server, child)
            continue
        destination = archive.get(child.name)
        if destination is None:
            if child.name in {"报告原件录入包清单.json", "报告原件录入包.json"}:
                destination = workspace.imports / child.name
            else:
                destination = workspace.imports / "legacy-data" / child.name
        plan.add_tree(child, destination)
    return plan


def copy_members(plan, server, members):
    info = file_status(members)
    if info is None or not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"成员目录无效：{members}")
    for member in sorted(members.iterdir()):
        if not stat.S_ISDIR(file_status(member).st_mode):
            raise ValueError(f"成员数据必须位于成员子目录：{member}")
        if member.name.casefold() == "default":
            raise ValueError(f"成员目录与默认档案冲突：{member}")
        token = server._profile_scope.set(member.name)
        try:
            member_db = server.db_path()
            plan.add_file(member / "health.db", member_db)
            locations = {
                "files": server.image_dir(),
                "diet-photos": server.diet_photo_dir(),
                "backups": server._backup_dir(),
            }
            for child in sorted(member.iterdir()):
                if child.name in LEGACY_DB_FILES:
                    continue
                plan.add_tree(child, locations.get(child.name, member_db.parent / child.name))
        finally:
            server._profile_scope.reset(token)


def read_db(path):
    require_file(path)
    for suffix in SQLITE_SIDECARS:
        file_status(path.with_name(path.name + suffix))
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True))


def check_integrity(connection, path):
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError(f"SQLite 完整性检查失败：{path}")


def snapshot(source, destination):
    with read_db(source) as original, closing(sqlite3.connect(destination)) as copy:
        original.backup(copy)
        copy.execute("PRAGMA journal_mode=DELETE")
        check_integrity(copy, source)


def db_contents(connection):
    tables = connection.execute(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'table' ORDER BY name"
    ).fetchall()
    contents = {}
    for name, schema in tables:
        escaped = name.replace('"', '""')
        # Backup preserves SQLite table order. Compare rows without loading the table into memory.
        digest = hashlib.sha256()
        for row in connection.execute(f'SELECT * FROM "{escaped}" NOT INDEXED'):
            digest.update(repr(row).encode("utf-8"))
            digest.update(b"\n")
        contents[(name, schema)] = digest.digest()
    return contents


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.digest()


def verify(plan):
    for directory in plan.directories:
        info = file_status(directory)
        if not info or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"目标目录缺失：{directory}")
    for destination, source in plan.files.items():
        require_file(destination)
        if source.suffix.lower() in DATABASE_SUFFIXES:
            with read_db(source) as original, read_db(destination) as copy:
                check_integrity(copy, destination)
                matches = db_contents(original) == db_contents(copy)
        else:
            matches = checksum(source) == checksum(destination)
        if not matches:
            raise ValueError(f"源与目标核对不一致：{destination}")


def apply(workspace, plan, server, initialize=False):
    lock = workspace.root / ".health-data.lock"
    workspace.root.mkdir(parents=True, exist_ok=True)
    with lock.open("x"):
        pass
    try:
        preflight(workspace, plan)
        write_plan(workspace, plan, server, initialize)
    finally:
        lock.unlink()


def write_plan(workspace, plan, server, initialize):
    created_files = []
    created_dirs = []
    try:
        for directory in ordered_directories(plan.directories):
            info = file_status(directory)
            if info is not None and stat.S_ISDIR(info.st_mode):
                continue
            try:
                directory.mkdir()
                created_dirs.append(directory)
            except FileExistsError:
                if not stat.S_ISDIR(file_status(directory).st_mode):
                    raise
        if initialize:
            with workspace.db_path.open("xb"):
                created_files.append(workspace.db_path)
            server.init_db()
            with read_db(workspace.db_path) as connection:
                check_integrity(connection, workspace.db_path)
            return

        with tempfile.TemporaryDirectory(prefix=".health-copy-", dir=workspace.root) as staging:
            # The main database is the connection sentinel. Publish it after all other files.
            for destination in sorted(plan.files, key=lambda path: (path == workspace.db_path, path)):
                source = plan.files[destination]
                copy_source = source
                if source.suffix.lower() in DATABASE_SUFFIXES:
                    copy_source = Path(staging) / "snapshot.sqlite"
                    snapshot(source, copy_source)
                with copy_source.open("rb") as original, destination.open("xb") as target:
                    created_files.append(destination)
                    shutil.copyfileobj(original, target)
                if checksum(copy_source) != checksum(destination):
                    raise ValueError(f"复制校验失败：{destination}")
                if copy_source != source:
                    copy_source.unlink()
    except BaseException:
        if initialize and workspace.db_path in created_files:
            for suffix in SQLITE_SIDECARS:
                workspace.db_path.with_name(workspace.db_path.name + suffix).unlink(missing_ok=True)
        for path in reversed(created_files):
            path.unlink(missing_ok=True)
        for directory in reversed(created_dirs):
            try:
                directory.rmdir()
            except OSError:
                pass
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="初始化新数据目录")
    migrate = commands.add_parser("migrate", help="从指定旧工程复制健康档案")
    check = commands.add_parser("verify", help="核对迁移前后的数据")
    for command in (migrate, check):
        command.add_argument("--source", required=True, type=Path, help="含 data/health.db 的旧工程目录")
    for command in (init, migrate):
        command.add_argument("--apply", action="store_true", help="执行写入（默认为预检）")
    args = parser.parse_args()
    try:
        workspace = require_external_config()
        import health_repository as server

        server.configure_workspace(workspace)
        if args.command == "init":
            plan = target_layout(workspace, server)
            plan.files[workspace.db_path] = workspace.db_path
        else:
            plan = migration_plan(workspace, server, args.source.resolve(strict=True))
        if args.command == "verify":
            verify(plan)
            print(f"核对通过：{len(plan.files)} 个文件。")
            return 0
        preflight(workspace, plan)
        print(f"目标数据根目录：{workspace.root}")
        for destination, source in sorted(plan.files.items()):
            label = "初始化" if args.command == "init" else str(source)
            print(f"  {label} → {destination}")
        if args.apply:
            apply(workspace, plan, server, initialize=(args.command == "init"))
            print(f"完成：{len(plan.files)} 个文件。")
        else:
            print("预检通过。确认源和目标后可添加 --apply。")
    except (WorkspaceError, OSError, ValueError, sqlite3.Error) as exc:
        print(f"数据工具：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

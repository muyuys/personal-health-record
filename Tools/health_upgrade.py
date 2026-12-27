"""预检、升级和恢复一套明确指定的健康档案 SQLite 数据库。"""

import argparse
from contextlib import ExitStack, closing, contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import sys
import tempfile

from health_data import SQLITE_SIDECARS, checksum, file_status
from workspace_config import WorkspaceError
from health_workspace import _from_toml, valid_profile_id


SQLITE_BUSY = getattr(sqlite3, "SQLITE_BUSY", 5)
SQLITE_LOCKED = getattr(sqlite3, "SQLITE_LOCKED", 6)


def config_workspace(path):
    # Use the same TOML syntax and layout as the services, with no environment fallback.
    path = path.absolute()
    if not file_status(path) or not path.is_file():
        raise ValueError(f"指定的 TOML 配置文件不存在：{path}")
    return _from_toml(path.resolve(strict=True))


def path_status(workspace, path):
    workspace.checked_path(path)
    for parent in (p for p in reversed(path.parents) if p.is_relative_to(workspace.root)):
        info = file_status(parent)
        if info and not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"数据目录无效：{parent}")
    return file_status(path)


def ordinary_file(info):
    return info is not None and stat.S_ISREG(info.st_mode) and info.st_nlink == 1


def sidecars(path):
    return [path.with_name(path.name + suffix) for suffix in SQLITE_SIDECARS]


def database_files(workspace, path):
    files = {}
    for part in (path, *sidecars(path)):
        info = path_status(workspace, part)
        if info is None and part != path:
            continue
        if not ordinary_file(info):
            raise ValueError(f"数据库或伴随文件缺失、类型无效或存在硬链接：{part}")
        files[part] = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    return files


def connect(path, options):
    connection = sqlite3.connect(path.as_uri() + "?" + options, uri=True, timeout=2)
    connection.row_factory = sqlite3.Row
    return closing(connection)


@contextmanager
def inspect_database(workspace, path):
    files = database_files(workspace, path)
    # immutable skips WAL recovery. Inspect data-bearing sidecars on a private copy
    # so SQLite never creates or updates a journal or shared memory in the archive.
    recovery = [part for part in sidecars(path) if part.name.endswith(("-wal", "-journal"))
                and part in files and files[part][2]]
    if recovery:
        with tempfile.TemporaryDirectory(prefix="health-inspect-") as temp:
            directory = Path(temp)
            for part in (path, *recovery):
                shutil.copyfile(part, directory / part.name)
            if database_files(workspace, path) != files:
                raise ValueError(f"预检期间 SQLite 文件发生变化，请停服后重试：{path}")
            with connect(directory / path.name, "mode=rw") as connection:
                connection.execute("PRAGMA query_only=ON")
                yield connection
    else:
        with connect(path, "mode=ro&immutable=1") as connection:
            connection.execute("PRAGMA query_only=ON")
            yield connection
        if database_files(workspace, path) != files:
            raise ValueError(f"预检期间 SQLite 文件发生变化，请停服后重试：{path}")


def check_health_db(connection, label):
    # The legacy and current health schemas both retain these tables.
    tables = {row[0] for row in connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('labs','reports')"
    )}
    if tables != {"labs", "reports"}:
        raise ValueError(f"缺少健康档案的旧版兼容表：{label}")
    if [row[0] for row in connection.execute("PRAGMA integrity_check")] != ["ok"]:
        raise ValueError(f"SQLite 完整性检查失败：{label}")


def validate_ids(ids):
    seen = set()
    for pid in ids:
        if not valid_profile_id(pid):
            raise ValueError("成员标识无效")
        key = pid.casefold()
        if key in seen or (key == "default" and pid != key):
            raise ValueError("成员标识无效或大小写冲突")
        seen.add(key)


def registered_members(connection):
    has_registry = connection.execute(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='members'"
    ).fetchone()
    ids = [row[0] for row in connection.execute("SELECT id FROM members")] if has_registry else []
    validate_ids(ids)
    return set(ids) - {"default"}


def member_directory(workspace):
    main = workspace.db_path
    return main.with_name(main.stem + "_members")


def discover(workspace, main):
    registered = registered_members(main)
    directory = member_directory(workspace)
    info = path_status(workspace, directory)
    ids = []
    if info:
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"成员库目录无效：{directory}")
        ids = sorted(child.name for child in directory.iterdir())
    validate_ids(["default", *ids])
    missing = registered.difference(ids)
    if missing:
        raise ValueError(f"已登记的成员缺少数据库：{', '.join(sorted(missing))}")
    return {pid: workspace.member_db_path(pid) for pid in ["default", *ids]}


def validate_current(schema, connection, pid):
    errors = schema.validate(connection)
    if errors:
        raise ValueError(f"成员 {pid} 模型校验失败：{'；'.join(errors)}")
    if connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise ValueError(f"成员 {pid} 外键校验失败")


def inspect(workspace, schema):
    databases = {}
    with inspect_database(workspace, workspace.member_db_path()) as main:
        check_health_db(main, "default")
        for pid, path in discover(workspace, main).items():
            with ExitStack() as stack:
                connection = main if pid == "default" else stack.enter_context(inspect_database(workspace, path))
                if pid != "default":
                    check_health_db(connection, pid)
                current = schema.is_current(connection)
                if current:
                    validate_current(schema, connection, pid)
                databases[pid] = current
    return databases


def backup_path(workspace, name):
    if not valid_profile_id(name):
        raise ValueError("备份名称只能使用字母、数字、下划线和连字符，且不能使用系统保留名称")
    return workspace.backups / name


def backup_database(original, destination):
    def check_busy(status, _remaining, _total):
        if status in (SQLITE_BUSY, SQLITE_LOCKED):
            raise sqlite3.OperationalError("SQLite 正被占用，请停服后重试")

    original.backup(destination, pages=128, progress=check_busy)


def write_backup(workspace, paths, folder):
    path_status(workspace, folder)
    folder.parent.mkdir(parents=True, exist_ok=True)
    folder.mkdir(mode=0o700)
    entries = []
    for pid, path in paths.items():
        database_files(workspace, path)
        target = folder / f"{pid}.sqlite"
        with target.open("xb"):
            pass
        with connect(path, "mode=ro") as original, connect(target, "mode=rw") as copy:
            backup_database(original, copy)
            if copy.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                raise ValueError(f"备份未能保存为独立 SQLite 文件：{target}")
            check_health_db(copy, pid)
        entries.append({"member": pid, "sha256": checksum(target).hex()})
    # The manifest is written last. A partial backup cannot be selected for restore.
    with (folder / "manifest.json").open("x", encoding="utf-8") as manifest:
        json.dump({"format": 1, "workspace": workspace.id, "databases": entries}, manifest, indent=2)
        manifest.write("\n")
        manifest.flush()
        os.fsync(manifest.fileno())


def verified_backup(workspace, folder):
    manifest_path = folder / "manifest.json"
    if not ordinary_file(path_status(workspace, manifest_path)):
        raise ValueError(f"缺少完整的备份清单：{folder}")
    with manifest_path.open(encoding="utf-8") as file:
        manifest = json.load(file)
    if (not isinstance(manifest, dict) or manifest.get("format") != 1
            or manifest.get("workspace") != workspace.id or not isinstance(manifest.get("databases"), list)):
        raise ValueError("备份清单格式不支持或与源工作区不匹配")
    entries = manifest["databases"]
    if any(not isinstance(entry, dict) or not isinstance(entry.get("sha256"), str)
           or not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]) for entry in entries):
        raise ValueError("备份清单缺少有效的文件校验值")
    ids = [entry.get("member") for entry in entries]
    validate_ids(ids)
    if "default" not in ids:
        raise ValueError("备份缺少主库")
    files = {}
    for entry in entries:
        pid = entry["member"]
        path = folder / f"{pid}.sqlite"
        digest = bytes.fromhex(entry["sha256"])
        if set(database_files(workspace, path)) != {path} or checksum(path) != digest:
            raise ValueError(f"成员 {pid} 备份校验失败")
        with connect(path, "mode=ro&immutable=1") as connection:
            check_health_db(connection, pid)
            if pid == "default" and registered_members(connection).difference(ids):
                raise ValueError("备份缺少已登记的成员数据库")
        files[pid] = (path, digest)
    return files


def guard_transaction(action, *args):
    # Deny explicit commits and the implicit commit that Python executescript issues.
    return sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_TRANSACTION else sqlite3.SQLITE_OK


def restore_committed(workspace, files, paths, attempted):
    failures = []
    for pid in reversed(attempted):
        source, digest = files[pid]
        target = paths[pid]
        try:
            if set(database_files(workspace, source)) != {source} or checksum(source) != digest:
                raise ValueError("备份已变化")
            database_files(workspace, target)
            with connect(source, "mode=ro&immutable=1") as original, connect(target, "mode=rw") as destination:
                backup_database(original, destination)
                check_health_db(destination, pid)
        except (OSError, ValueError, sqlite3.Error) as exc:
            failures.append(f"{pid} ({exc})")
    return failures


def apply_upgrade(workspace, schema, folder):
    attempted = []
    try:
        with ExitStack() as stack:
            def lock(path):
                database_files(workspace, path)
                connection = stack.enter_context(connect(path, "mode=rw"))
                connection.execute("PRAGMA foreign_keys=ON")
                connection.execute("BEGIN IMMEDIATE")
                return connection

            main = lock(workspace.member_db_path())
            paths = discover(workspace, main)
            connections = {pid: main if pid == "default" else lock(path) for pid, path in paths.items()}
            for pid, connection in connections.items():
                check_health_db(connection, pid)
            pending = {pid: connection for pid, connection in connections.items() if not schema.is_current(connection)}
            if not pending:
                for pid, connection in connections.items():
                    validate_current(schema, connection, pid)
                return False

            write_backup(workspace, paths, folder)
            files = verified_backup(workspace, folder)
            print(f"升级前数据库备份已校验：{folder}")
            for pid, connection in connections.items():
                connection.set_authorizer(guard_transaction)
                if pid in pending:
                    schema.upgrade(connection)
                if not connection.in_transaction or not schema.is_current(connection):
                    raise ValueError(f"成员 {pid} 未在调用方事务内完成升级")
                check_health_db(connection, pid)
                validate_current(schema, connection, pid)
                # Python 3.10 requires a callable to re-enable authorization.
                connection.set_authorizer(lambda *_: sqlite3.SQLITE_OK)

            for pid, connection in pending.items():
                attempted.append(pid)
                try:
                    connection.commit()
                except BaseException:
                    if connection.in_transaction:
                        # Closing this connection will roll back its uncommitted transaction.
                        attempted.pop()
                    raise
    except BaseException as exc:
        if attempted:
            failures = restore_committed(workspace, files, paths, attempted)
            if failures:
                raise ValueError(f"自动回滚未完成，保留备份 {folder}：{'；'.join(failures)}") from exc
            raise ValueError(f"提交失败，已从 {folder} 回滚：{exc}") from exc
        raise
    return True


def restore_targets(source, target, files):
    if (target.root.is_relative_to(source.root) or source.root.is_relative_to(target.root)):
        raise ValueError("恢复目标与源工作区必须使用互不包含的数据根目录")
    if path_status(target, member_directory(target)) is not None:
        raise ValueError("恢复目标已存在成员目录，请选用新工作区")
    paths = {pid: target.member_db_path(pid) for pid in files}
    for path in paths.values():
        for part in (path, *sidecars(path)):
            if path_status(target, part) is not None:
                raise ValueError(f"恢复目标已存在：{part}")
    return paths


def restore(source, target, folder, apply):
    files = verified_backup(source, folder)
    paths = restore_targets(source, target, files)
    for pid, path in paths.items():
        print(f"成员 {pid} → {path}")
    if not apply:
        return
    created = []
    directories = []
    try:
        # Publish the main database last, after member databases are verified.
        for pid in sorted(paths, key=lambda pid: (pid == "default", pid)):
            path = paths[pid]
            original_path, digest = files[pid]
            for part in (path, *sidecars(path)):
                if path_status(target, part) is not None:
                    raise ValueError(f"恢复目标已存在：{part}")
            for directory in reversed(path.parents):
                if not directory.is_dir():
                    directory.mkdir()
                    directories.append(directory)
            if set(database_files(source, original_path)) != {original_path}:
                raise ValueError(f"成员 {pid} 备份已变化")
            with original_path.open("rb") as original, path.open("xb") as copy:
                created.append(path)
                shutil.copyfileobj(original, copy)
                copy.flush()
                os.fsync(copy.fileno())
            if checksum(path) != digest:
                raise ValueError(f"成员 {pid} 恢复后校验失败")
    except BaseException:
        for path in reversed(created):
            path.unlink()
        for directory in reversed(directories):
            try:
                directory.rmdir()
            except OSError:
                pass
        raise


def schema_module():
    try:
        import schema_upgrade
    except ModuleNotFoundError as exc:
        if exc.name not in ("schema_upgrade", "health_schema"):
            raise
        raise ValueError("缺少 Tools/schema_upgrade.py 或 server/health_schema.py，请使用已经集成离线升级模块的工程版本") from None
    return schema_upgrade


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="明确指定源工作区 TOML")
    commands = parser.add_subparsers(dest="command", required=True)
    upgrade = commands.add_parser("upgrade", help="检查或升级主库和成员库")
    upgrade.add_argument("--backup", help="storage.backups 内尚未使用的备份名称")
    upgrade.add_argument("--apply", action="store_true", help="停服后执行升级")
    commands.add_parser("verify", help="只读校验所有数据库的当前模型")
    recover = commands.add_parser("restore", help="检查或恢复到另一个离线工作区")
    recover.add_argument("--backup", required=True, help="storage.backups 内的备份名称")
    recover.add_argument("--target-config", type=Path, required=True, help="独立恢复目标的 TOML")
    recover.add_argument("--apply", action="store_true", help="执行离线恢复")
    args = parser.parse_args(argv)
    if args.command == "upgrade" and args.apply and not args.backup:
        upgrade.error("--apply 需要 --backup")
    try:
        workspace = config_workspace(args.config)
        if args.command == "restore":
            folder = backup_path(workspace, args.backup)
            restore(workspace, config_workspace(args.target_config), folder, args.apply)
            print("恢复完成。" if args.apply else "恢复预检通过。")
            return 0
        schema = schema_module()
        folder = backup_path(workspace, args.backup) if args.command == "upgrade" and args.backup else None
        statuses = inspect(workspace, schema)
        for pid, current in statuses.items():
            print(f"成员 {pid}：{'已升级并通过校验' if current else '待升级'}")
        if args.command == "verify" and not all(statuses.values()):
            raise ValueError("存在尚未升级的数据库")
        if args.command == "upgrade" and not all(statuses.values()):
            if folder is not None and path_status(workspace, folder) is not None:
                raise ValueError(f"备份目标已存在：{folder}")
            if args.apply:
                changed = apply_upgrade(workspace, schema, folder)
                print("升级完成。" if changed else "所有数据库已是当前模型。")
            else:
                print("升级预检通过。")
    except (WorkspaceError, OSError, ValueError, sqlite3.Error) as exc:
        print(f"数据库升级工具：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

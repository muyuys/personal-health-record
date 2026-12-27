"""Read the startup data configuration without creating files or directories."""

from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import re


PROJECT_ROOT = Path(__file__).resolve().parents[1]
_PROFILE_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")
_UNSET = object()
_is_reserved = getattr(os.path, "isreserved", lambda name: Path(name).is_reserved())


class WorkspaceError(ValueError):
    """The supplied startup configuration cannot be used."""


def valid_profile_id(pid: str) -> bool:
    return isinstance(pid, str) and bool(_PROFILE_ID.fullmatch(pid)) and not _is_reserved(pid)


def confined_path(root: Path, relative: str) -> Path | None:
    """Return an ordinary relative path, without following aliases or symlinks."""
    parts = relative.split("/")
    if any(not part or part.startswith(".") or part.endswith((".", " "))
           or any(ch in part for ch in "\\:\x00") or _is_reserved(part)
           for part in parts):
        return None
    path = root.joinpath(*parts)
    return path if _unredirected(path) else None


def _unredirected(path: Path) -> bool:
    try:
        return path.resolve() == path
    except (OSError, RuntimeError, ValueError):
        return False


@dataclass(frozen=True)
class Workspace:
    id: str
    name: str
    root: Path
    db_path: Path
    documents: Path
    originals: Path
    backups: Path
    exports: Path
    imports: Path
    adapter: str = "local"
    allow_create: bool = False

    def member_db_path(self, pid: str = "default") -> Path:
        if not valid_profile_id(pid):
            raise WorkspaceError("成员标识无效")
        if pid == "default":
            return self.checked_path(self.db_path)
        path = self.db_path.parent / (self.db_path.stem + "_members") / pid / "health.db"
        return self.checked_path(path)

    def checked_path(self, path: Path) -> Path:
        """Recheck derived paths before use so newly added links cannot redirect I/O."""
        if ".." in path.parts or not path.is_relative_to(self.root) or not _unredirected(path):
            raise WorkspaceError("数据路径无效")
        return path

    def agent_token_path(self) -> Path:
        return self.checked_path(self.db_path.with_suffix(".agent-token"))

    def is_connected(self) -> bool:
        try:
            return self.member_db_path().is_file()
        except (WorkspaceError, OSError):
            return False

    def public_runtime(self, *, ai: bool = False, ocr: bool = False) -> dict:
        return public_runtime(self, ai=ai, ocr=ocr)


def _path(value, key: str, base: Path | None = None) -> Path:
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        raise WorkspaceError(f"{key} 必须是有效路径")
    try:
        path = Path(value).expanduser()
        return ((base / path) if base is not None else path).resolve()
    except (OSError, RuntimeError, ValueError):
        raise WorkspaceError(f"{key} 路径无法解析") from None


def _table(config: dict, key: str) -> dict:
    value = config.get(key, {})
    if not isinstance(value, dict):
        raise WorkspaceError(f"[{key}] 必须是 TOML 表")
    return value


def _text(table: dict, key: str) -> str:
    value = table.get(key.rsplit(".", 1)[-1])
    if not isinstance(value, str) or not value.strip():
        raise WorkspaceError(f"{key} 必须是非空字符串")
    return value.strip()


def _from_toml(config_path: Path) -> Workspace:
    try:
        import tomllib
    except ModuleNotFoundError:
        try:
            import tomli as tomllib
        except ModuleNotFoundError:
            raise WorkspaceError("Python 3.10 需安装 tomli 才能读取 HEALTH_CONFIG") from None
    try:
        with config_path.open("rb") as stream:
            config = tomllib.load(stream)
    except (OSError, ValueError):
        raise WorkspaceError("无法读取 HEALTH_CONFIG 指定的 TOML 配置") from None

    runtime = _table(config, "runtime")
    workspace = _table(config, "workspace")
    database = _table(config, "database")
    storage = _table(config, "storage")
    adapter = runtime.get("adapter", "local")
    if adapter not in ("local", "workbuddy"):
        raise WorkspaceError("运行适配器不可用")
    if database.get("provider", "sqlite") != "sqlite":
        raise WorkspaceError("数据库提供方不可用，目前支持 sqlite")
    if storage.get("provider", "filesystem") != "filesystem":
        raise WorkspaceError("文件存储提供方不可用，目前支持 filesystem")

    root = _path(workspace.get("root"), "workspace.root", config_path.parent)
    if root.is_relative_to(PROJECT_ROOT) or PROJECT_ROOT.is_relative_to(root):
        raise WorkspaceError("workspace.root 必须是独立于工程的持久目录")
    if root.exists() and not root.is_dir():
        raise WorkspaceError("workspace.root 必须是目录")

    def within_root(value, key):
        path = _path(value, key, root)
        if path == root or not path.is_relative_to(root):
            raise WorkspaceError(f"{key} 必须位于 workspace.root 内")
        return path

    db = within_root(database.get("path", "health.db"), "database.path")
    if db.exists() and not db.is_file():
        raise WorkspaceError("database.path 必须指向 SQLite 文件")
    defaults = {"documents": "private_data", "originals": "报告原件", "backups": "backups",
                "exports": "exports", "imports": "imports"}
    dirs = {key: within_root(storage.get(key, default), f"storage.{key}") for key, default in defaults.items()}
    for key, path in dirs.items():
        if path.exists() and not path.is_dir():
            raise WorkspaceError(f"storage.{key} 必须是目录")
    # Keep the member tree and fallback attachments separate from the configured storage trees.
    separation = [db, db.with_name(db.stem + "_members"), root / "diet-photos", *dirs.values()]
    for index, path in enumerate(separation):
        if any(other.is_relative_to(path) or path.is_relative_to(other) for other in separation[index + 1:]):
            raise WorkspaceError("数据库、成员子库与各存储目录必须分开")

    return Workspace(_text(workspace, "workspace.id"), _text(workspace, "workspace.name"),
                     root, db, adapter=adapter, **dirs)


def workspace_for_db(db_path: Path | str) -> Workspace:
    """Adapt the explicit legacy/test database path and its sibling directories."""
    db = _path(str(db_path), "数据库", None)
    if db.exists() and not db.is_file():
        raise WorkspaceError("数据库路径必须指向 SQLite 文件")
    root = db.parent
    return Workspace("local", "本机健康档案", root, db, root / "private_data", root / "报告原件",
                     root / "backups", root / "exports", root / "imports", allow_create=True)


def load_workspace(legacy_db_path: Path | str | None = None) -> Workspace | None:
    """Resolve HEALTH_CONFIG first, then an explicit legacy CLI or environment path."""
    if "HEALTH_CONFIG" in os.environ:
        return _from_toml(_path(os.environ["HEALTH_CONFIG"], "HEALTH_CONFIG"))
    if legacy_db_path is not None:
        return workspace_for_db(legacy_db_path)
    if "HEALTH_DB_PATH" in os.environ:
        return workspace_for_db(os.environ["HEALTH_DB_PATH"])
    return None


def public_runtime(workspace=_UNSET, *, ai: bool = False, ocr: bool = False) -> dict:
    """Expose the bound connection without revealing its location or credentials."""
    if workspace is _UNSET:
        try:
            workspace = load_workspace()
        except WorkspaceError:
            workspace = None
    connected = workspace is not None and workspace.is_connected()
    identifier = ""
    if connected:
        paths = (workspace.db_path, workspace.originals, workspace.documents, workspace.backups,
                 workspace.exports, workspace.imports)
        identity = "\0".join([workspace.id, *(os.path.normcase(str(path)) for path in paths)])
        identifier = sha256(identity.encode("utf-8")).hexdigest()
    return {"workspace": {"connected": connected, "id": identifier,
                          "name": workspace.name if connected else ""},
            "capabilities": {"ai": connected and ai, "ocr": connected and ocr,
                             "backup": connected, "workspaceSwitch": False,
                             "localFileAccess": connected and workspace.adapter == "local",
                             "modelSettings": connected and workspace.adapter == "local"}}

"""Shared configuration entry point for standalone Python and Node tools."""

import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from health_workspace import WorkspaceError, load_workspace


def require_workspace():
    workspace = load_workspace()
    if workspace is None:
        raise WorkspaceError("请先设置 HEALTH_CONFIG 指向外部 TOML 配置。")
    return workspace


def require_external_config():
    if "HEALTH_CONFIG" not in os.environ:
        raise WorkspaceError("此命令需要 HEALTH_CONFIG 指向外部 TOML 配置。")
    workspace = require_workspace()
    if workspace.root.is_relative_to(ROOT):
        raise WorkspaceError("数据根目录必须位于工程外。")
    return workspace


def main():
    try:
        workspace = load_workspace()
    except WorkspaceError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    paths = ("root", "db_path", "documents", "originals", "backups", "exports", "imports")
    result = {name: str(getattr(workspace, name)) for name in paths} if workspace else None
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())

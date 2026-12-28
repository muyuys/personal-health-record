"""以锁定依赖构建 WorkBuddy 前端，并打包显式列出的运行文件。"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .assets import PUBLIC_ASSETS, allowed_asset

ROOT = Path(__file__).resolve().parents[1]
PNPM = "pnpm@10.28.2"

RUNTIME_FILES = (
    "backend/requirements.txt",
    "backend/app/__init__.py",
    "backend/app/data/lab_analytes.json",
    "backend/app/db.py",
    "backend/app/deps.py",
    "backend/app/lab_std.py",
    "backend/app/main.py",
    "backend/app/models.py",
    "backend/app/routers/__init__.py",
    "backend/app/routers/features.py",
    "backend/app/routers/recovery.py",
    "backend/app/routers/snapshot.py",
    "backend/app/routers/visits.py",
    "backend/app/standard_io.py",
    "deploy/assets.py",
    "deploy/workbuddy.py",
    "deploy/README.md",
    "server/health_services.py",
    "server/health_schema.py",
    "server/health_repository.py",
    "server/health_workspace.py",
)
FRONTEND_FILES = (
    "index.html", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
    "tsconfig.json", "vite.config.ts",
)


def _source(path: Path, root: Path) -> Path:
    if path.resolve() != path or not path.is_file() or not path.is_relative_to(root):
        raise ValueError(f"缺少所需的普通工程文件 {path.relative_to(root)}")
    return path


def _build_frontend(staging: Path) -> Path:
    tracked = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "frontend/src"], cwd=ROOT,
    ).decode("utf-8").split("\0")
    src_files = [
        path.removeprefix("frontend/") for path in tracked
        if Path(path).suffix in {".ts", ".tsx", ".css"}
    ]
    for name in [*FRONTEND_FILES, *src_files, *(f"public/{p}" for p in PUBLIC_ASSETS)]:
        original = _source(ROOT / "frontend" / name, ROOT)
        destination = staging / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(original, destination)

    corepack = shutil.which("corepack.cmd" if os.name == "nt" else "corepack")
    if corepack is None:
        raise RuntimeError("构建需要 Node.js 和 Corepack")
    env = {key: value for key, value in os.environ.items() if not key.startswith("VITE_")}
    subprocess.run([corepack, PNPM, "install", "--frozen-lockfile"], cwd=staging, env=env, check=True)
    subprocess.run([corepack, PNPM, "run", "build"], cwd=staging, env=env, check=True)
    return staging / "dist"


def build_package(output: Path) -> None:
    output = output.resolve()
    production_files = {name: _source(ROOT / name, ROOT) for name in RUNTIME_FILES}
    with tempfile.TemporaryDirectory(prefix="health-workbuddy-") as directory:
        dist = _build_frontend(Path(directory).resolve())
        _source(dist / "index.html", dist)
        for source in dist.rglob("*"):
            relative = source.relative_to(dist).as_posix()
            if allowed_asset(relative):
                production_files[f"public/{relative}"] = _source(source, dist)
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as stream:
            pending = Path(stream.name)
        try:
            with ZipFile(pending, "w") as archive:
                for name, path in sorted(production_files.items()):
                    entry = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                    entry.external_attr = 0o100644 << 16
                    archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
            pending.replace(output)
        finally:
            pending.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="部署 ZIP 的输出路径")
    build_package(parser.parse_args().output)


if __name__ == "__main__":
    main()

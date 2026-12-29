# -*- coding: utf-8 -*-
"""同源 API 与共享工作区的启动装配。"""
from __future__ import annotations

import logging
import os
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

import health_repository as hs
import health_schema
import health_services as hf
from .deps import profile_context, resolve_profile
from .routers import backup, features, maintenance, snapshot, visits

from health_workspace import Workspace, WorkspaceError, load_workspace, public_runtime

log = logging.getLogger(__name__)
PROJECT_ROOT = Path(__file__).resolve().parents[2]
NO_STORE = {"Cache-Control": "no-store"}
NO_WORKSPACE = "尚未连接健康档案，请配置外部工作区并重启服务"
INLINE_FILE_HEADERS = {"X-Content-Type-Options": "nosniff"}
PDF_FILE_HEADERS = {**INLINE_FILE_HEADERS, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"}


def _file_response(target: Path) -> FileResponse:
    if target.suffix.lower() == ".pdf":
        return FileResponse(target, media_type="application/pdf", headers=PDF_FILE_HEADERS)
    return FileResponse(target, headers=INLINE_FILE_HEADERS)


class InitializationRequired(WorkspaceError):
    pass


def _load_storage(deployed: bool) -> Workspace | None:
    config = os.environ.get("HEALTH_CONFIG")
    if deployed and config is None:
        return None
    if deployed:
        try:
            inside_release = Path(config).resolve().is_relative_to(PROJECT_ROOT)
        except RuntimeError:
            raise WorkspaceError("部署配置路径无法解析") from None
        if inside_release:
            raise WorkspaceError("部署配置须位于发布目录之外")

    workspace = load_workspace()
    if workspace is None:
        return None
    if workspace.adapter != ("workbuddy" if deployed else "local"):
        raise WorkspaceError("配置的运行适配器与当前入口不符")
    if not workspace.is_connected() and not workspace.allow_create:
        raise InitializationRequired("工作区数据库尚未初始化，请先显式初始化数据库")
    return workspace


def _runtime_payload(workspace: Workspace | None, *, ai_enabled: bool, deployed: bool) -> dict:
    payload = public_runtime(workspace, ai=ai_enabled, ocr=ai_enabled)
    if deployed:
        payload["capabilities"]["localFileAccess"] = False
    return payload


def create_app(*, authorize: Callable[[Request], None] | None = None) -> FastAPI:
    """部署入口通过 authorize 接入经过验证的访问者。"""
    deployed = authorize is not None

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.workspace = None
        app.state.workspace_error = NO_WORKSPACE
        try:
            workspace = _load_storage(deployed)
            if workspace is not None:
                hs.check_workspace(workspace)
                hs.configure_workspace(workspace)
                hs.init_db()
                hf.install(local=not deployed)
                app.state.workspace = workspace
        except health_schema.SchemaError as e:
            app.state.workspace_error = str(e)
        except InitializationRequired as e:
            app.state.workspace_error = str(e)
        except (WorkspaceError, OSError, ValueError, sqlite3.Error):
            app.state.workspace_error = "工作区配置、存储或数据库不可用，请检查配置与初始化状态后重启服务"
            log.warning("健康档案工作区无法启动")
        try:
            yield
        finally:
            app.state.workspace = None
            hs.configure_workspace(None)

    app = FastAPI(title="个人健康档案", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.deployed = deployed
    app.state.workspace = None
    app.state.workspace_error = NO_WORKSPACE

    @app.middleware("http")
    async def prevent_private_caching(request: Request, call_next):
        origin = request.headers.get("origin")
        if not deployed and origin:
            from urllib.parse import urlsplit
            try:
                parsed = urlsplit(origin)
                local = parsed.scheme in ("http", "https") and parsed.hostname in ("localhost", "127.0.0.1", "::1")
            except ValueError:
                local = False
            if not local:
                return JSONResponse({"detail": "仅允许本机页面访问"}, status_code=403, headers=NO_STORE)
        response = await call_next(request)
        if request.url.path.startswith(("/api/", "/files/", "/originals/")):
            response.headers.update(NO_STORE)
        return response

    if not deployed:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request, _exc):
        return JSONResponse({"detail": "请求格式无效"}, status_code=422)

    @app.exception_handler(Exception)
    async def service_error(_request, _exc):
        log.error("健康档案请求执行失败")
        return JSONResponse({"detail": "健康档案请求失败"}, status_code=500, headers=NO_STORE)

    def require_workspace(request: Request):
        workspace = request.app.state.workspace
        if workspace is None or not workspace.is_connected():
            raise HTTPException(503, request.app.state.workspace_error)
        if authorize is not None:
            authorize(request)

    @app.get("/api/runtime")
    def runtime(request: Request):
        workspace = request.app.state.workspace
        if workspace is not None and authorize is not None:
            try:
                authorize(request)
            except HTTPException:
                workspace = None
        model = features.model_status(deployed) if workspace is not None and workspace.is_connected() else {}
        return _runtime_payload(workspace, ai_enabled=bool(model.get("configured")), deployed=deployed)

    private = APIRouter(dependencies=[Depends(require_workspace)])
    private.include_router(visits.router)
    private.include_router(snapshot.router)
    private.include_router(backup.router)
    private.include_router(maintenance.router)
    private.include_router(features.router)

    @private.get("/api/health")
    def health(pid: str = Depends(resolve_profile)):
        """已连接档案的服务状态。"""
        with profile_context(pid):
            model = features.model_status(deployed)
            backups = sorted(p.name for p in hs._backup_dir().glob("health-*.db"))
            status = hs.export_status()
        return {
            "ok": True, "service": "fastapi-upgrade",
            "engine": model.get("model", ""), "local": bool(model.get("local")),
            "connectionLabel": model.get("connectionLabel", ""),
            "dataNotice": model.get("dataNotice", ""), "ready": bool(model.get("configured")),
            "error": "" if model.get("configured") else "尚未配置多模态模型",
            "backups": backups, "lastExportAt": status.get("lastExportAt"),
            "exportDue": bool(status.get("due", False)),
        }

    @private.get("/files/{name}")
    def serve_file(name: str, pid: str = Depends(resolve_profile)):
        with hf.scope(pid):
            target = hs.attachment_path(name)
        if target is None:
            raise HTTPException(404, "文件不存在")
        return _file_response(target)

    @private.get("/api/originals/{relative:path}")
    def serve_original(relative: str, pid: str = Depends(resolve_profile)):
        with hf.scope(pid):
            target = hs.original_path(relative)
        if target is None:
            raise HTTPException(404, "文件不存在")
        return _file_response(target)

    @private.get("/api/documents/{relative:path}")
    def read_document(relative: str, pid: str = Depends(resolve_profile)):
        with hf.scope(pid):
            text = hs.read_document(relative)
        if text is None:
            raise HTTPException(404, "文件不存在")
        return {"text": text}

    @app.get("/manifest.webmanifest")
    def serve_manifest():
        root = Path(__file__).resolve().parents[2]
        for candidate in (
            root / "frontend" / "dist" / "manifest.webmanifest",
            root / "frontend" / "public" / "manifest.webmanifest",
        ):
            if candidate.is_file():
                return FileResponse(candidate, media_type="application/manifest+json")
        raise HTTPException(404, "manifest 不存在")

    app.include_router(private)
    return app


app = create_app()

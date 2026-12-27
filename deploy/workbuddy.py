"""WorkBuddy 的 ASGI 入口。由受信平台适配器填入 ASGI 认证上下文。"""
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from starlette.authentication import AuthCredentials, BaseUser

from backend.app.main import create_app
from .assets import allowed_asset

STATIC_ROOT = Path(__file__).resolve().parents[1] / "public"
WORKSPACE_PERMISSION = "health:workspace"


def authorize_workspace(request: Request) -> None:
    user = request.scope.get("user")
    credentials = request.scope.get("auth")
    if not isinstance(user, BaseUser) or not user.is_authenticated:
        raise HTTPException(401, "需要经过验证的访问者身份")
    if not isinstance(credentials, AuthCredentials) or WORKSPACE_PERMISSION not in credentials.scopes:
        raise HTTPException(403, "当前访问者无权访问此工作区")
    origin = request.headers.get("Origin")
    if request.method not in {"GET", "HEAD", "OPTIONS"} and origin:
        if origin != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "不允许的请求来源")


def create_workbuddy_app(static_root: Path = STATIC_ROOT):
    app = create_app(authorize=authorize_workspace)
    root = static_root.resolve()

    def static_file(relative: str):
        if not allowed_asset(relative):
            raise HTTPException(404, "资源不存在")
        target = root / relative
        if target.resolve() != target or not target.is_file():
            raise HTTPException(404, "资源不存在")
        return FileResponse(target, headers={"X-Content-Type-Options": "nosniff"})

    @app.get("/", include_in_schema=False)
    def index():
        return static_file("index.html")

    @app.get("/assets/{path:path}", include_in_schema=False)
    def asset(path: str):
        return static_file("assets/" + path)

    return app


app = create_workbuddy_app()


if __name__ == "__main__":
    import os
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT") or "8000"), proxy_headers=False)

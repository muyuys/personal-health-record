# -*- coding: utf-8 -*-
"""复用共享服务的成员、模型和本机 MCP 服务。"""
from __future__ import annotations

from contextlib import closing

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from ..deps import profile_context, resolve_profile, valid_profile_id
from ..legacy import features as hf, legacy as hs

router = APIRouter(prefix="/api", tags=["features"])


def model_status(deployed: bool) -> dict:
    try:
        status = hf.ai_status()
        if deployed and status.get("local"):
            return {"configured": False}
        return status
    except (OSError, ValueError, KeyError):
        return {"configured": False}


def _require_model(request: Request):
    if not model_status(request.app.state.deployed).get("configured"):
        raise HTTPException(503, "尚未配置可用的模型服务")


def _local_only(request: Request):
    if request.app.state.deployed:
        raise HTTPException(403, "该接口仅供本机服务使用")


@router.get("/profiles")
def profiles():
    return {"profiles": [p for p in hf.profiles() if valid_profile_id(p["id"])]}


@router.post("/profiles")
def save_profile(data: dict = Body(...)):
    pid = data.get("id")
    if pid and not valid_profile_id(pid):
        raise HTTPException(400, "档案码格式无效")
    try:
        return hf.save_member(data)
    except ValueError:
        raise HTTPException(400, "请检查成员称呼、关系和档案码")


@router.get("/ai/status")
def ai_status(request: Request, pid: str = Depends(resolve_profile)):
    with hf.scope(pid):
        return model_status(request.app.state.deployed)


@router.get("/ai/config", dependencies=[Depends(_local_only)])
def get_ai_config():
    return hf.ai_config()


@router.post("/ai/config", dependencies=[Depends(_local_only)])
def post_ai_config(data: dict = Body(...)):
    try:
        return hf.save_ai_config(data)
    except ValueError:
        raise HTTPException(400, "请检查模型地址、名称及凭据设置")


@router.get("/ai/models", dependencies=[Depends(_require_model)])
def ai_models(request: Request, pid: str = Depends(resolve_profile)):
    try:
        with hf.scope(pid):
            return hf.ai_models(refresh=request.query_params.get("refresh") == "1")
    except Exception:
        return {"models": [], "error": "无法获取模型列表，请检查连接设置"}


@router.get("/ai/history")
def ai_history(pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        return {"messages": hf.history()}


@router.get("/ai/refs")
def ai_refs(pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        return hf.refs()


@router.post("/ai/reset")
def ai_reset(pid: str = Depends(resolve_profile)):
    with profile_context(pid):
        return hf.reset_history()


@router.post("/ai/chat", dependencies=[Depends(_require_model)])
def ai_chat(data: dict = Body(...), pid: str = Depends(resolve_profile)):
    try:
        with profile_context(pid):
            return hf.chat(data)
    except ValueError:
        raise HTTPException(400, "请检查问题和引用的档案记录")
    except Exception:
        raise HTTPException(502, "操作失败，请检查模型配置后重试")


def _analyze_image(action, raw: bytes, pid: str):
    if len(raw) > hs.MAX_IMAGE:
        raise HTTPException(413, "图片大小超出限制")
    try:
        with hf.scope(pid):
            return action(raw)
    except ValueError:
        raise HTTPException(400, "图片或识别结果格式无效")
    except Exception:
        raise HTTPException(502, "模型未返回可解析的结果，请检查多模态模型设置")


@router.post("/ai/parse", dependencies=[Depends(_require_model)])
async def ai_parse(request: Request, pid: str = Depends(resolve_profile)):
    return await run_in_threadpool(_analyze_image, hf.parse_image, await request.body(), pid)


@router.post("/ai/meal", dependencies=[Depends(_require_model)])
async def ai_meal(request: Request, pid: str = Depends(resolve_profile)):
    return await run_in_threadpool(_analyze_image, hf.parse_meal, await request.body(), pid)


@router.post("/agent", dependencies=[Depends(_local_only)])
def agent_action(request: Request, data: dict = Body(...)):
    """本机 MCP 的单独凭据从当前工作区读取。"""
    if not hf.agent_authorized(request.headers.get("Authorization", "")):
        raise HTTPException(401, "无效的 agent 凭证")
    pid = data.get("profile_id")
    if pid is not None and not valid_profile_id(pid):
        raise HTTPException(400, "档案码格式无效")
    try:
        result = hf.agent(data)
    except ValueError:
        raise HTTPException(400, "请检查请求和目标档案")
    except Exception:
        raise HTTPException(502, "agent 执行失败")
    from . import snapshot
    snapshot.invalidate_snapshot(pid)
    return result


@router.get("/mcp/config", dependencies=[Depends(_local_only)])
def mcp_config(request: Request):
    server = request.scope.get("server")
    port = (server[1] if server else None) or 8001
    return {"mcpServers": {"health": {"command": "python",
                                      "args": ["-m", "server.health_mcp",
                                               "--url", f"http://127.0.0.1:{port}"]}}}


def startup_init(*, local: bool):
    """初始化共享成员目录及默认档案对话表。"""
    if local:
        hf.install(hs)
        return
    with closing(hf.registry()) as registry, registry:
        registry.execute(
            "CREATE TABLE IF NOT EXISTS members "
            "(id TEXT PRIMARY KEY, name TEXT NOT NULL, relation TEXT, created_at INTEGER)"
        )
        registry.execute("INSERT OR IGNORE INTO members VALUES ('default','我的档案','本人',0)")
    hf.init_chat()

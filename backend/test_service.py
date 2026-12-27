"""Loopback FastAPI fixture for tests that also exercise the MCP subprocess."""
from contextlib import contextmanager
import socket
import threading
import time

import uvicorn

from backend.app.main import create_app


@contextmanager
def running_service():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        service = uvicorn.Server(uvicorn.Config(create_app(), log_level="error", access_log=False))
        thread = threading.Thread(target=service.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if service.started:
                    break
                if not thread.is_alive():
                    raise RuntimeError("FastAPI startup failed")
                time.sleep(0.05)
            else:
                raise TimeoutError("FastAPI startup timed out")
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            service.should_exit = True
            thread.join(timeout=5)

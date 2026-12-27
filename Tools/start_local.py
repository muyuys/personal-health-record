"""Start the local API and built React app on the same loopback port."""
import os
import sys
from pathlib import Path
from webbrowser import open as open_browser
from urllib.request import urlopen
import threading
import time

import tempfile
import argparse

project = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--empty", action="store_true", help="Preview with a temporary blank database")
parser.add_argument("--quiet", action="store_true")
args = parser.parse_args()
if args.empty:
    preview = tempfile.TemporaryDirectory(prefix="health-preview-")
    os.environ.pop("HEALTH_CONFIG", None)
    os.environ["HEALTH_DB_PATH"] = str(Path(preview.name) / "health.db")
elif not ({"HEALTH_CONFIG", "HEALTH_DB_PATH"} & os.environ.keys()):
    config = project / "config/local.toml"
    if config.is_file():
        os.environ["HEALTH_CONFIG"] = str(config)
sys.path.insert(0, str(project))
if sys.platform == "win32" and sys.prefix == sys.base_prefix:
    venv = project / "backend/.venv"
    if (venv / "pyvenv.cfg").is_file():
        version = ".".join(map(str, sys.version_info[:2]))
        if f"version = {version}." in (venv / "pyvenv.cfg").read_text():
            sys.path.insert(1, str(venv / "Lib/site-packages"))
from backend.app.main import app
from deploy.assets import allowed_asset
from fastapi import HTTPException
from fastapi.responses import FileResponse
import uvicorn

site = project / "frontend/dist"
port = 18766 if args.empty else 18765
url = f"http://127.0.0.1:{port}/"
if not (site / "index.html").is_file():
    raise SystemExit("Build frontend first: cd frontend && npm run build")

@app.get("/")
def home():
    return FileResponse(site / "index.html", headers={"Cache-Control":"no-store"})

@app.get("/assets/{name:path}")
def asset(name: str):
    relative = "assets/" + name
    path = site / relative
    if not allowed_asset(relative) or path.resolve() != path or not path.is_file():
        raise HTTPException(404)
    return FileResponse(path, headers={"Cache-Control":"no-store"})

def ready():
    import json
    try:
        with urlopen(url + "api/runtime", timeout=1) as res:
            workspace = json.load(res)["workspace"]
        from health_workspace import public_runtime
        return workspace == public_runtime()["workspace"]
    except Exception:
        return False

def open_when_ready():
    for _ in range(40):
        if ready():
            open_browser(url)
            return
        time.sleep(.5)

if __name__ == "__main__":
    if ready():
        if not args.quiet:
            open_browser(url)
        sys.exit(0)
    if not args.quiet:
        threading.Thread(target=open_when_ready, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=port, access_log=False, proxy_headers=False)

"""Make shared storage modules available for both app.main and backend.app.main."""
from pathlib import Path
import sys

_server = str(Path(__file__).resolve().parents[2] / "server")
if _server not in sys.path:
    sys.path.insert(0, _server)

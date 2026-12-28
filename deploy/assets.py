"""WorkBuddy 构建与 HTTP 托管共用的前端资源白名单。"""
import mimetypes
import re

# 本地 pdfjs-dist worker 为 .mjs；显式登记，避免托管时按未知二进制类型下发。
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")

PUBLIC_ASSETS = frozenset({
    "assets/data.js",
    "assets/features.css",
    "assets/markdown.js",
    "assets/metrics.css",
    "assets/metrics.js",
    "assets/parse.js",
    "assets/profile-menu.css",
    "assets/release.json",
    "assets/settings.css",
    "assets/styles.css",
    "assets/ui-refinement.css",
    "assets/vendor/echarts.min.js",
})
BUILD_ASSET = re.compile(r"assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(?:js|css)")
PDF_WORKER_ASSET = re.compile(r"assets/pdf\.worker(?:\.min)?-[A-Za-z0-9_-]{8}\.mjs")


def allowed_asset(path: str) -> bool:
    if not isinstance(path, str) or "\\" in path or "\x00" in path or ".." in path.split("/"):
        return False
    return (
        path == "index.html"
        or path in PUBLIC_ASSETS
        or bool(BUILD_ASSET.fullmatch(path))
        or bool(PDF_WORKER_ASSET.fullmatch(path))
    )

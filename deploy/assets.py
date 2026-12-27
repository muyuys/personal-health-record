"""WorkBuddy 构建与 HTTP 托管共用的前端资源白名单。"""
import re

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


def allowed_asset(path: str) -> bool:
    return path == "index.html" or path in PUBLIC_ASSETS or bool(BUILD_ASSET.fullmatch(path))

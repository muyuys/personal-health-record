# -*- coding: utf-8 -*-
"""共用旧服务的工作区、成员上下文和数据访问。"""
from __future__ import annotations

import sys
from pathlib import Path

# 把仓库根的 server/ 目录加入 import 路径，再导入旧模块
_ROOT = Path(__file__).resolve().parents[2]
_SERVER = _ROOT / "server"
if str(_SERVER) not in sys.path:
    sys.path.insert(0, str(_SERVER))

import health_server as legacy  # noqa: E402
import health_features as features  # noqa: E402

features.h = legacy

# 常用函数直出，供 router 直接调用
get_all = legacy.get_all
init_db = legacy.init_db
export_status = legacy.export_status
replace_labs = legacy.replace_labs
replace_reports = legacy.replace_reports
replace_state = legacy.replace_state
replace_history = legacy.replace_history
replace_vitals = legacy.replace_vitals
replace_symptoms = legacy.replace_symptoms
replace_diet_days = legacy.replace_diet_days
replace_diet_weeks = legacy.replace_diet_weeks
replace_sleep_logs = legacy.replace_sleep_logs
replace_issue_status = legacy.replace_issue_status
replace_todo_items = legacy.replace_todo_items
replace_profile_overrides = legacy.replace_profile_overrides
list_originals = legacy.list_originals
image_dir = legacy.image_dir
diet_photo_dir = legacy.diet_photo_dir

__all__ = [
    "legacy", "get_all", "init_db", "export_status",
    "replace_labs", "replace_reports", "replace_state", "replace_history",
    "replace_vitals", "replace_symptoms", "replace_diet_days", "replace_diet_weeks",
    "replace_sleep_logs", "replace_issue_status", "replace_todo_items",
    "replace_profile_overrides", "list_originals", "image_dir", "diet_photo_dir",
]

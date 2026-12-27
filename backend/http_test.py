# -*- coding: utf-8 -*-
"""HTTP 集成测试：真启 FastAPI（TestClient），用临时库跑通就诊闭环 + 409 冲突。

不接触真实 data/health.db。单条就诊写不要求 X-Health-Version，批量 PUT 必须携带。
"""
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402


def main():
    with tempfile.TemporaryDirectory(prefix="fastapi_it_") as directory, patch.dict(
        os.environ, {"HEALTH_DB_PATH": str(Path(directory) / "health.db")}
    ):
        os.environ.pop("HEALTH_CONFIG", None)
        with TestClient(app) as c:
            run_requests(c)
    print("\nALL HTTP INTEGRATION TESTS PASSED")


def run_requests(c):
    # 1) 建
    r = c.post("/api/visits", json={
        "date": "2026-11-09", "visitType": "门诊", "department": "心内科",
        "hospital": "新医院", "doctor": "张医生", "chief": "胸闷",
        "diagnosis": "心律不齐", "summary": "建议观察", "note": "", "reportId": "",
    })
    assert r.status_code == 201, r.text
    v = r.json()
    vid = v["item"]["id"]
    assert v["revision"] == 0
    print("[1] POST create OK, id=", vid, "revision=0")

    # 2) 列表
    r = c.get("/api/visits")
    assert r.status_code == 200 and any(x["id"] == vid for x in r.json())
    print("[2] GET list OK, count=", len(r.json()))

    # 3) 详情
    r = c.get(f"/api/visits/{vid}")
    assert r.status_code == 200 and r.json()["department"] == "心内科"
    print("[3] GET detail OK")

    # 4) 正常更新 expected_revision=0 -> revision=1
    payload = dict(r.json())
    payload["chief"] = "胸闷加重"
    payload["expected_revision"] = 0
    r = c.put(f"/api/visits/{vid}", json=payload)
    assert r.status_code == 200, r.text
    assert r.json()["revision"] == 1 and r.json()["item"]["chief"] == "胸闷加重"
    print("[4] PUT update OK, revision=1")

    # 5) 冲突：再用过期 expected_revision=0 -> 409
    payload["expected_revision"] = 0
    r = c.put(f"/api/visits/{vid}", json=payload)
    assert r.status_code == 409, f"应 409，实际 {r.status_code} {r.text}"
    print("[5] PUT stale revision -> 409 OK")

    # 6) 删除（错误 revision -> 409）
    r = c.delete(f"/api/visits/{vid}?expected_revision=0")
    assert r.status_code == 409, f"删除应 409，实际 {r.status_code}"
    print("[6] DELETE stale revision -> 409 OK")

    # 7) 删除（正确 revision -> 204）
    r = c.delete(f"/api/visits/{vid}?expected_revision=1")
    assert r.status_code == 204, f"删除应 204，实际 {r.status_code} {r.text}"
    r = c.get(f"/api/visits/{vid}")
    assert r.status_code == 404
    print("[7] DELETE correct revision -> 204 OK, 记录已删")

    # 8) 批量 PUT 必须带非空 X-Health-Version；单条就诊接口不受影响
    for headers in ({}, {"X-Health-Version": ""}, {"X-Health-Version": "   "}):
        r = c.put("/api/vitals", headers=headers, json=[
            {"id": "v-no-version", "date": "2000-01-01", "pulse": 60},
        ])
        assert r.status_code == 428, f"缺少版本应 428，实际 {r.status_code} {r.text}"
    snap = c.get("/api/all").json()
    assert snap["vitals"] == [], "无版本写入不应落库"
    version = snap["snapshotVersion"]
    r = c.put("/api/vitals", headers={"X-Health-Version": version}, json=[])
    assert r.status_code == 200, r.text
    assert r.json()["snapshotVersion"] != version
    print("[8] 批量 PUT 版本头校验 OK")

if __name__ == "__main__":
    main()

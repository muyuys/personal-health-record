# -*- coding: utf-8 -*-
"""就诊描述智能整理 mock 测试：仅使用虚构示例数据，不访问网络、不触碰真实档案。"""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.main import create_app
import health_services as hf


class VisitExtractTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "health.db"
        environment = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.database)})
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("HEALTH_CONFIG", None)

    def start(self):
        context = TestClient(create_app())
        client = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return client

    def post_extract(self, client, payload, headers=None):
        return client.post("/api/ai/visit-extract", json=payload, headers=headers or {})

    def test_extract_sends_only_description_and_returns_structured_text(self):
        client = self.start()
        seeded = client.post("/api/visits", json={
            "date": "2026-01-02", "visitType": "门诊", "department": "示例科",
            "hospital": "示例医院", "doctor": "示例医生", "chief": "示例原因",
            "diagnosis": "其他记录秘密标记ALPHA", "summary": "其他记录秘密标记BETA",
            "note": "", "reportId": "",
        })
        self.assertEqual(seeded.status_code, 201, seeded.text)
        before = client.get("/api/all").json()
        description = "诊断：示例高血压；检查：血常规、示例检查\n用药：示例药片 5mg 每日1次\n复诊：2周后复查"
        fake_answer = {
            "diagnosis": "示例高血压",
            "exams": ["血常规", "示例检查"],
            "medications": [{"name": "示例药片", "dose": "5mg", "frequency": "每日1次", "raw": "示例药片 5mg 每日1次"}],
            "followUp": "2周后复查",
        }
        calls = []

        def fake_call(messages, model=None):
            calls.append(messages)
            return "```json\n" + json.dumps(fake_answer, ensure_ascii=False) + "\n```"

        with patch.object(hf, "ai_status", return_value={"configured": True, "model": "mock-model"}), \
                patch.object(hf, "call_model", side_effect=fake_call):
            response = self.post_extract(client, {"text": "  " + description + "  "})

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["diagnosis"], "示例高血压")
        self.assertEqual(body["exams"], ["血常规", "示例检查"])
        self.assertEqual(body["medications"], [{
            "name": "示例药片", "dose": "5mg", "frequency": "每日1次", "raw": "示例药片 5mg 每日1次",
        }])
        self.assertEqual(body["followUp"], "2周后复查")
        self.assertEqual(body["sourceText"], description)
        self.assertTrue(body["reviewRequired"])
        self.assertEqual(body["engine"], "model")
        self.assertEqual(len(calls), 1)
        message_text = json.dumps(calls[0], ensure_ascii=False)
        self.assertNotIn("其他记录秘密标记", message_text)
        user_content = calls[0][1]["content"]
        sent_text = user_content[0]["text"] if isinstance(user_content, list) else user_content
        self.assertEqual(sent_text, description)
        # 只整理不入库：不自动保存就诊、不创建用药或待办提醒
        self.assertEqual(client.get("/api/all").json(), before)

    def test_missing_fields_stay_empty_without_inventing_dose(self):
        client = self.start()
        fake_answer = {
            "diagnosis": "",
            "exams": [],
            "medications": [{"name": "示例药片", "raw": "示例药片"}],
            "followUp": "",
        }
        with patch.object(hf, "ai_status", return_value={"configured": True}), \
                patch.object(hf, "call_model", return_value=json.dumps(fake_answer, ensure_ascii=False)):
            response = self.post_extract(client, {"text": "用药：示例药片"})
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["diagnosis"], "")
        self.assertEqual(body["exams"], [])
        self.assertEqual(body["followUp"], "")
        self.assertEqual(body["medications"][0]["dose"], "")
        self.assertEqual(body["medications"][0]["frequency"], "")

    def test_invalid_input_rejected_without_echoing_or_calling_model(self):
        client = self.start()
        secret = "虚构敏感示例SECRET" + "字" * 4000
        payloads = [{}, {"text": ""}, {"text": "   "}, {"text": 123}, {"text": None}, {"text": secret}]
        for index, payload in enumerate(payloads):
            with self.subTest(index=index):
                with patch.object(hf, "ai_status", return_value={"configured": True}), \
                        patch.object(hf, "call_model") as call:
                    response = self.post_extract(client, payload)
                self.assertEqual(response.status_code, 400, response.text)
                call.assert_not_called()
                self.assertNotIn("虚构敏感示例SECRET", response.text)

    def test_unconfigured_model_returns_503_without_calling_model(self):
        client = self.start()
        with patch.object(hf, "ai_status", return_value={"configured": False}), \
                patch.object(hf, "call_model") as call:
            response = self.post_extract(client, {"text": "诊断：示例"})
        self.assertEqual(response.status_code, 503, response.text)
        self.assertIn("尚未配置", response.json()["detail"])
        call.assert_not_called()

    def test_unknown_profile_is_rejected_without_calling_model(self):
        client = self.start()
        with patch.object(hf, "ai_status", return_value={"configured": True}), \
                patch.object(hf, "call_model") as call:
            response = self.post_extract(client, {"text": "诊断：示例"}, headers={"X-Health-Profile": "not-a-member"})
        self.assertEqual(response.status_code, 404, response.text)
        call.assert_not_called()

    def test_invalid_or_oversized_model_output_returns_generic_502(self):
        client = self.start()
        before = client.get("/api/all").json()
        bad_outputs = [
            "not json",
            "[]",
            json.dumps({"diagnosis": ["wrong"]}, ensure_ascii=False),
            json.dumps({"diagnosis": "x" * 501}, ensure_ascii=False),
            json.dumps({"exams": ["示例"] * 21}, ensure_ascii=False),
            json.dumps({"medications": [{"name": "示例药", "dose": 5}]}, ensure_ascii=False),
            json.dumps({"diagnosis": "x" * 70000}, ensure_ascii=False),
        ]
        for index, answer in enumerate(bad_outputs):
            with self.subTest(index=index):
                with patch.object(hf, "ai_status", return_value={"configured": True}), \
                        patch.object(hf, "call_model", return_value=answer):
                    response = self.post_extract(client, {"text": "虚构敏感示例SECRET 诊断：示例"})
                self.assertEqual(response.status_code, 502, response.text)
                self.assertEqual(response.json()["detail"], "整理失败，请检查模型配置后重试")
                self.assertNotIn("虚构敏感示例SECRET", response.text)
        self.assertEqual(client.get("/api/all").json(), before)

    def test_model_failure_returns_generic_502_without_leaking_input(self):
        client = self.start()
        with patch.object(hf, "ai_status", return_value={"configured": True}), \
                patch.object(hf, "call_model", side_effect=RuntimeError("模型调用失败")):
            response = self.post_extract(client, {"text": "虚构敏感示例SECRET 诊断：示例"})
        self.assertEqual(response.status_code, 502, response.text)
        self.assertEqual(response.json()["detail"], "整理失败，请检查模型配置后重试")
        self.assertNotIn("虚构敏感示例SECRET", response.text)


if __name__ == "__main__":
    unittest.main()

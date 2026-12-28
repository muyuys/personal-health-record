# -*- coding: utf-8 -*-
"""PDF 报告附件的上传、读取、备份恢复、隔离与标准包语义回归。"""
import base64
import io
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.main import create_app
import health_repository as hs

PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"
IMAGE = b"synthetic image bytes"


def data_url(raw, mime="application/pdf"):
    return f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")


class PdfAttachmentTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.database = self.root / "health.db"
        environment = patch.dict(os.environ, {"HEALTH_DB_PATH": str(self.database)})
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop("HEALTH_CONFIG", None)

    def start(self):
        context = TestClient(create_app())
        client = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return client

    def version(self, client, headers=None):
        return client.get("/api/all", headers=headers or {}).json()["snapshotVersion"]

    def report(self, **overrides):
        return {"id": "r-pdf", "date": "2000-01-01", "title": "合成报告", **overrides}

    def test_pdf_upload_read_export_restore_and_member_isolation(self):
        client = self.start()
        saved = client.put("/api/reports", json=[self.report(file=data_url(PDF))], headers={
            "X-Health-Version": self.version(client),
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        url = saved.json()["files"][0]
        self.assertTrue(url.startswith("/files/") and url.endswith(".pdf"), url)

        response = client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, PDF)
        self.assertEqual(response.headers["content-type"].split(";")[0], "application/pdf")
        self.assertIn("nosniff", response.headers["x-content-type-options"].lower())
        self.assertIn("default-src 'none'", response.headers["content-security-policy"])
        self.assertIn("sandbox", response.headers["content-security-policy"])

        self.assertEqual(client.get("/api/all").json()["reports"][0]["file"], url)
        exported = client.get("/api/export").json()
        self.assertEqual(exported["reports"][0]["file"], data_url(PDF))

        member = client.post("/api/profiles", json={"name": "合成目标成员"}).json()["id"]
        headers = {"X-Health-Profile": member}
        restored = client.post("/api/import", json=exported, headers={
            **headers, "X-Health-Version": self.version(client, headers),
        })
        self.assertEqual(restored.status_code, 200, restored.text)
        member_url = client.get("/api/all", headers=headers).json()["reports"][0]["file"]
        self.assertTrue(member_url.endswith(f"?profile={member}"), member_url)
        self.assertEqual(client.get(member_url).content, PDF)
        isolated = client.post("/api/profiles", json={"name": "合成隔离成员"}).json()["id"]
        self.assertEqual(client.get(url, headers={"X-Health-Profile": isolated}).status_code, 404)

        foreign = client.put("/api/reports", json=[
            self.report(file=member_url),
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(foreign.status_code, 400, foreign.text)
        reverse = client.put("/api/reports", json=[
            self.report(file=url + "?profile=default"),
        ], headers={**headers, "X-Health-Version": self.version(client, headers)})
        self.assertEqual(reverse.status_code, 400, reverse.text)

        image = client.put("/api/reports", json=[self.report(id="r-image", file=data_url(IMAGE, "image/png"))], headers={
            "X-Health-Version": self.version(client),
        })
        self.assertEqual(image.status_code, 200, image.text)
        self.assertEqual(client.get(image.json()["files"][0]).content, IMAGE)

    def test_pdf_validation_limit_and_report_only(self):
        client = self.start()
        for raw in (b"not a pdf", b"%PDF-1.4\n1 0 obj\n"):
            with self.subTest(raw=raw):
                rejected = client.put("/api/reports", json=[
                    self.report(file=data_url(raw)),
                ], headers={"X-Health-Version": self.version(client)})
                self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual(client.get("/api/all").json()["reports"], [])

        self.assertEqual(hs.MAX_PDF, 20 * 1024 * 1024)
        with patch.object(hs, "MAX_PDF", 16):
            oversized = client.put("/api/reports", json=[
                self.report(file=data_url(PDF)),
            ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(oversized.status_code, 400, oversized.text)
        self.assertEqual(client.get("/api/all").json()["reports"], [])

        diet = client.put("/api/diet-days", json=[{
            "id": "diet-pdf", "date": "2000-01-01", "photo": data_url(PDF),
        }], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(diet.status_code, 400, diet.text)

        saved = client.put("/api/reports", json=[self.report(file=data_url(PDF))], headers={
            "X-Health-Version": self.version(client),
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        diet_url = client.put("/api/diet-days", json=[{
            "id": "diet-pdf-url", "date": "2000-01-01", "photo": saved.json()["files"][0],
        }], headers={"X-Health-Version": saved.json()["snapshotVersion"]})
        self.assertEqual(diet_url.status_code, 400, diet_url.text)

        other = client.put("/api/reports", json=[
            self.report(id="r-other", file=data_url(IMAGE, "application/zip")),
        ], headers={"X-Health-Version": self.version(client)})
        self.assertEqual(other.status_code, 200, other.text)
        self.assertEqual(other.json()["files"][0], "")
        self.assertEqual(list(self.root.rglob("*.zip")), [])

    def test_standard_package_still_omits_pdf_attachments(self):
        client = self.start()
        saved = client.put("/api/reports", json=[self.report(file=data_url(PDF))], headers={
            "X-Health-Version": self.version(client),
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        for kind in ("csv", "sqlite"):
            with self.subTest(kind=kind):
                archive = client.get("/api/export/standard", params={"format": kind})
                self.assertEqual(archive.status_code, 200)
                with zipfile.ZipFile(io.BytesIO(archive.content)) as package:
                    for name in package.namelist():
                        content = package.read(name)
                        self.assertNotIn(PDF, content)
                        self.assertNotIn(base64.b64encode(PDF), content)
                upload = {
                    "format": kind,
                    "fileBase64": base64.b64encode(archive.content).decode("ascii"),
                    "mappings": [{"sourceCode": "default", "targetCode": f"pdf-{kind}", "targetName": "合成目标"}],
                }
                imported = client.post("/api/import/standard", json=upload)
                self.assertEqual(imported.status_code, 200, imported.text)
                snapshot = client.get("/api/all", params={"profile": f"pdf-{kind}"}).json()
                self.assertEqual(snapshot["reports"][0]["file"], "")
        self.assertEqual(len(list(self.root.rglob("*.pdf"))), 1)


if __name__ == "__main__":
    unittest.main()

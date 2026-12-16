"""Offline tests with actual rasterized text; no simulated OCR results."""

import io
import os
import shutil
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfWriter
from sqlalchemy import create_engine

import ocr
import spaces


def owner(request: Request):
    if not request.headers.get("x-owner"):
        raise HTTPException(401)


def page(text):
    image = Image.new("RGB", (1000, 310), "white")
    ImageDraw.Draw(image).multiline_text(
        (40, 30),
        text,
        fill="black",
        font=ImageFont.truetype("DejaVuSans.ttf", 48),
        spacing=20,
    )
    return image


def encode(image, kind, **kwargs):
    out = io.BytesIO()
    image.save(out, kind, **kwargs)
    return out.getvalue()


class OCRTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tools = os.getenv("TEST_OCR_BIN")
        if tools:
            patcher = patch.object(ocr, "TOOL_PATH", tools + os.pathsep + ocr.TOOL_PATH)
            patcher.start()
            cls.addClassCleanup(patcher.stop)
        app = FastAPI()
        ocr.install(app, None, owner)
        cls.api = TestClient(app, headers={"x-owner": "1"})
        cls.addClassCleanup(cls.api.close)

    def upload(self, data, mime="image/png", **params):
        return self.api.post(
            "/api/ocr", params=params, headers={"content-type": mime}, content=data
        )

    def tools(self):
        for name in ("pdfinfo", "pdftoppm", "tesseract"):
            if not shutil.which(name, path=ocr.TOOL_PATH):
                self.skipTest("Requires " + name)

    def test_owner_and_limits(self):
        for path in ("/api/ocr", "/api/ocr/chats/a/files/b"):
            self.assertEqual(
                self.api.post(path, headers={"x-owner": ""}).status_code, 401
            )
        self.assertEqual(self.upload(b"").status_code, 413)
        self.assertEqual(self.upload(b"x" * (ocr.MAX_BYTES + 1)).status_code, 413)
        self.assertEqual(self.upload(b"abc", "image/svg+xml").status_code, 415)
        for params in [
            dict(language="xx"),
            dict(first=0),
            dict(last=101),
            dict(first=3, last=2),
            dict(last=6),
        ]:
            self.assertEqual(
                self.upload(b"", "application/pdf", **params).status_code, 422
            )
        self.assertEqual(self.upload(b"abc", first=2).status_code, 422)
        with ocr.SLOT:
            self.assertEqual(self.upload(b"abc").status_code, 429)

    def test_invalid_files(self):
        small = Image.new("RGB", (50, 50), "red")
        for data in [
            b"not a scan",
            encode(small, "JPEG"),
            encode(Image.new("L", (8001, 4)), "PNG"),
            encode(
                small,
                "PNG",
                save_all=True,
                append_images=[Image.new("RGB", (50, 50), "blue")],
            ),
        ]:
            self.assertEqual(self.upload(data).status_code, 422)
        for rule in ("active", "password", "long"):
            pdf = PdfWriter()
            for i in range(101 if rule == "long" else 1):
                pdf.add_blank_page(100, 100)
            if rule == "active":
                pdf.add_js("")
            if rule == "password":
                pdf.encrypt("test")
            out = io.BytesIO()
            pdf.write(out)
            self.assertEqual(
                self.upload(out.getvalue(), "application/pdf").status_code, 422
            )

    def test_languages_and_formats(self):
        self.tools()
        mixed = "\u041f\u0440\u0438\u0432\u0435\u0442 \u041c\u043e\u0441\u043a\u0432\u0430\n\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e\nHello London"
        for language, kind, text in [
            ("ru", "PNG", "\u041f\u0440\u0438\u0432\u0435\u0442 \u041c\u043e\u0441\u043a\u0432\u0430"),
            ("uk", "JPEG", "\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e"),
            ("en", "WEBP", "Hello London"),
            ("mixed", "PNG", mixed),
        ]:
            with self.subTest(language=language):
                response = self.upload(
                    encode(page(text), kind), "image/" + kind.lower(), language=language
                )
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["text"].split(), text.split())
        blank = self.upload(encode(page(""), "PNG")).json()
        self.assertEqual(blank["empty"], [1])
        self.assertEqual(blank["text"], "")

    def test_pdf_and_explicit_save(self):
        self.tools()
        import pgserver

        scan = encode(
            page("First page"),
            "PDF",
            save_all=True,
            append_images=[page("\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e"), page("Hello London")],
        )
        response = self.upload(scan, "application/pdf", first=2, last=3)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["pages"], 3)
        self.assertEqual(response.json()["text"], "\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e\n\nHello London")
        self.assertEqual(self.upload(scan, "application/pdf", first=4).status_code, 422)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        self.addCleanup(pg.cleanup)
        db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        self.addCleanup(db.dispose)
        with db.begin() as c:
            spaces.query(c, "CREATE TABLE chats(id text primary key)")
            spaces.query(c, "INSERT INTO chats VALUES('a'),('b')")
            spaces.init(c)
            ocr.init(c)
        app = FastAPI()
        spaces.install(app, db, owner)
        ocr.install(app, db, owner)
        files = "/api/spaces/chats/a/files"
        with TestClient(app, headers={"x-owner": "1"}) as client:
            fid = client.post(files, files={"file": ("scan.pdf", scan)}).json()["id"]
            self.assertEqual(
                client.post("/api/ocr/chats/b/files/" + fid).status_code, 404
            )
            result = client.post(
                "/api/ocr/chats/a/files/" + fid + "?first=2&language=uk"
            ).json()
            self.assertEqual(result["text"], "\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e")
            self.assertEqual(len(client.get(files).json()), 1)
            revised = result["text"] + "!"
            txt = client.post(
                files, files={"file": ("result.txt", revised.encode())}
            ).json()["id"]
            self.assertEqual(client.get(files + "/" + txt).json()["preview"], revised)
            self.assertEqual(
                client.post("/api/ocr/chats/a/files/" + txt).status_code, 415
            )
            with db.connect() as c:
                self.assertEqual(
                    spaces.query(
                        c, "SELECT body FROM space_files WHERE id=:i", i=fid
                    ).scalar(),
                    scan,
                )
                self.assertEqual(spaces.context(c, "a", "prompt"), "prompt")

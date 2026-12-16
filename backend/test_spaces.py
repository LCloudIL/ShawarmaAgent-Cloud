"""Offline checks with a disposable PostgreSQL cluster."""

import io
import tempfile
import unittest
import pgserver
from pypdf import PdfWriter
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
import spaces

BASE = "/api/spaces"
FILES = BASE + "/chats/a/files"


def owner(request: Request):
    if not request.headers.get("x-owner"):
        raise HTTPException(401)


class SpaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        pg = pgserver.get_server(temp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            spaces.query(
                c,
                "CREATE TABLE chats(id text primary key,title text,updated timestamptz)",
            )
            spaces.query(c, "INSERT INTO chats(id,title) VALUES('a','A'),('b','B')")
            spaces.query(
                c,
                "CREATE TABLE jobs(seq bigserial primary key,id text,chat_id text,prompt text,result text,status text,created_at timestamptz default now())",
            )
            spaces.query(
                c,
                """INSERT INTO jobs(id,chat_id,prompt,result,status) SELECT n::text,'a','Ask '||n, CASE WHEN n=1 THEN 'Old %_x' END,'done' FROM generate_series(1,521) n""",
            )
            spaces.init(c)
            spaces.init(c)
        app = FastAPI()
        spaces.install(app, cls.db, owner)
        cls.api = TestClient(app, headers={"x-owner": "1"})
        cls.addClassCleanup(cls.api.close)

    def setUp(self):
        with self.db.begin() as c:
            spaces.query(c, "TRUNCATE space_files")

    def ctx(self, cid="a"):
        with self.db.begin() as c:
            return spaces.context(c, cid, "prompt")

    def test_guard(self):
        for path, method in [
            (BASE, "GET"),
            (BASE + "/history?export=true", "GET"),
            (FILES, "POST"),
            (FILES + "/i", "DELETE"),
            (FILES + "/i", "PUT"),
        ]:
            self.assertEqual(
                self.api.request(method, path, headers={"x-owner": ""}).status_code, 401
            )

    def test_organize(self):
        self.assertEqual(self.api.post(BASE, json={"name": " "}).status_code, 422)
        sid = self.api.post(BASE, json={"name": "Дом"}).json()["id"]
        self.assertEqual(
            self.api.patch(BASE + "/" + sid, json={"name": "Работа"}).json()["name"],
            "Работа",
        )
        chat = BASE + "/chats/a"
        self.assertEqual(self.api.put(chat, json={"space_id": "bad"}).status_code, 404)
        self.assertEqual(
            self.api.put(chat, json={"space_id": sid}).json()["space_id"], sid
        )
        self.assertEqual(
            self.api.patch(chat, json={"name": "Заметки"}).json()["title"], "Заметки"
        )
        self.api.delete(BASE + "/" + sid)
        self.assertIn(
            {"id": "a", "title": "Заметки", "space_id": None},
            self.api.get(BASE).json()["chats"],
        )

    def test_history(self):
        path = BASE + "/history"
        p = self.api.get(path).json()
        self.assertEqual(len(p["rows"]), spaces.PAGE)
        self.assertEqual(
            self.api.get(path, params={"before": p["next"]}).json()["rows"][0]["seq"],
            501,
        )
        self.assertEqual(
            self.api.get(path, params={"term": "old %_"}).json()["rows"][0]["seq"], 1
        )
        self.assertEqual(
            self.api.get(path, params={"term": "%"}).json()["rows"][0]["seq"], 1
        )
        self.assertFalse(self.api.get(path + "?chat=b").json()["rows"])
        export = self.api.get(path + "?chat=a&export=true")
        self.assertIn("attachment", export.headers["content-disposition"])
        self.assertEqual([r["seq"] for r in export.json()], list(range(1, 522)))

    def test_files(self):
        content = "first\r\nsecond\nthird".encode()
        fid = self.api.post(FILES, files={"file": ("План.md", content)}).json()["id"]
        path = FILES + "/" + fid
        self.assertEqual(self.ctx(), "prompt")
        self.assertNotIn("preview", self.api.get(FILES).json()[0])
        self.assertEqual(self.api.get(path).json()["preview"], "first\nsecond\nthird")
        download = self.api.get(path + "?download=true")
        self.assertEqual(download.content, content)
        self.assertEqual(download.headers["content-type"], "application/octet-stream")
        self.assertIn("attachment", download.headers["content-disposition"])
        for method in ["GET", "PUT", "DELETE"]:
            self.assertEqual(
                self.api.request(
                    method, path.replace("/a/", "/b/"), json={"excerpt": "second"}
                ).status_code,
                404,
            )
        for value in ["invented", "a" * 3001]:
            self.assertEqual(
                self.api.put(path, json={"excerpt": value}).status_code, 422
            )
        self.api.put(path, json={"excerpt": "second"})
        self.assertIn("second", self.ctx())
        self.assertNotIn("first", self.ctx())
        self.assertEqual(self.ctx("b"), "prompt")
        self.api.put(path, json={"excerpt": ""})
        self.assertEqual(self.ctx(), "prompt")
        self.api.put(path, json={"excerpt": "third"})
        self.api.delete(path)
        self.assertEqual(self.ctx(), "prompt")
        self.assertEqual(self.api.get(path).status_code, 404)

    def test_limits(self):
        for name, body in [
            ("a.html", b"hello"),
            ("../x.csv", b"hello"),
            ("a.txt", b"a\0"),
            ("x.md", b"\xff"),
            ("x.pdf", b"bad"),
            ("x.txt", b""),
            ("x.txt", b"x" * (spaces.MAX_BYTES + 20000)),
        ]:
            self.assertIn(
                self.api.post(FILES, files={"file": (name, body)}).status_code,
                (413, 422),
            )
        for n in range(4):
            fid = self.api.post(
                FILES, files={"file": ("a.csv", b"first,second")}
            ).json()["id"]
            self.assertEqual(
                self.api.put(FILES + "/" + fid, json={"excerpt": "first"}).status_code,
                200 if n < 3 else 409,
            )

    def test_pdf(self):
        writer = PdfWriter()
        writer.add_blank_page(200, 200)

        def data():
            output = io.BytesIO()
            writer.write(output)
            return output.getvalue()

        self.assertFalse(spaces.extract("file.pdf", data()).strip())
        writer.add_js("void(0)")
        with self.assertRaises(HTTPException):
            spaces.extract("file.pdf", data())


if __name__ == "__main__":
    unittest.main()

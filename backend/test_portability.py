"""Synthetic only. Run with ../../v/bin/python -B test_portability.py."""

import io
import json
import tempfile
import unittest
from unittest.mock import patch

import pgserver
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image
from pypdf import PdfWriter
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

import library
import portability as p
import spaces

PASSWORD = "синтетический пароль 123"
HEADERS = {"content-type": "application/octet-stream", "x-test": "session"}
FILE = b"abc\r\nxyz\n"


def owner(request: Request):
    if not request.headers.get("x-test"):
        raise HTTPException(401)
    return request.headers["x-test"]


def line(**item):
    return json.dumps(item, ensure_ascii=False).encode() + b"\n"


class TransferTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://"),
            poolclass=NullPool,
        )
        with cls.db.begin() as c:
            c.execute(
                text(
                    """CREATE TABLE chats(id text primary key, title text not null, instructions text default '')"""
                )
            )
            c.execute(
                text(
                    """CREATE TABLE jobs(seq bigserial primary key,id text unique not null,chat_id text not null references chats,
                       prompt text not null,status text not null default 'queued',result text,created_at timestamptz default now(),image bytea)"""
                )
            )
            spaces.init(c)
            library.init(c)
            p.init(c)
            p.init(c)
        app = FastAPI()
        p.install(app, cls.db, owner)
        cls.client = TestClient(app, headers=HEADERS)
        cls.addClassCleanup(cls.client.close)
        buf = io.BytesIO()
        Image.new("RGB", (4, 4), "orange").save(buf, format="JPEG")
        cls.jpeg = buf.getvalue()

    def setUp(self):
        with self.db.begin() as c:
            c.execute(text("TRUNCATE spaces,chats,portable_imports CASCADE"))
            c.execute(
                text("INSERT INTO spaces VALUES ('s','Работа'),('empty','Пустое')")
            )
            c.execute(
                text(
                    """INSERT INTO chats VALUES ('a','Синтетика','SECRET instructions','s'),
                       ('b',:title,'',NULL)"""
                ),
                {"title": "/sh\nSECRET code"},
            )
            c.execute(
                text(
                    """INSERT INTO jobs(id,chat_id,prompt,status,result,image) VALUES
                       ('one','a','Фото','done','Ответ',:image),('two','a','В очереди','queued',NULL,NULL),
                       ('three','a','В работе','running','SECRET partial',NULL),('four','a','Что?','failed','Ошибка',NULL),
                       ('five','b',:raw,'done','SECRET result',NULL),('six','a',:code,'failed',NULL,NULL),
                       ('seven','b','/js SECRET','cancelled',NULL,NULL)"""
                ),
                {
                    "image": self.jpeg,
                    "raw": "/sh\nSECRET code",
                    "code": " \t/python\tSECRET",
                },
            )
            c.execute(
                text(
                    """INSERT INTO space_files(id,chat_id,name,body,preview,excerpt)
                      VALUES ('f','a','test.md',:data,'SECRET preview','SECRET excerpt')"""
                ),
                {"data": FILE},
            )
            c.execute(
                text(
                    """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant) VALUES
                       ('g',NULL,'memory','Общая','Глобальная',true,false), ('local','a','skill','Навык','Локальный',true,true)"""
                )
            )

    def post(self, action, archive=b"", headers=None, password=PASSWORD, **kwargs):
        return self.client.post(
            "/api/portability/" + action,
            headers=headers,
            content=line(password=password, **kwargs) + archive,
        )

    def export(self, scope="all", cid=None):
        r = self.post("export", scope=scope, chat_id=cid)
        self.assertEqual(r.status_code, 200, r.content[:150])
        self.assertIn("no-store", r.headers["cache-control"])
        self.assertIn("attachment", r.headers["content-disposition"])
        return r.content

    def preview(self, archive):
        r = self.post("preview", archive)
        self.assertEqual(r.status_code, 200, r.text)
        data = r.json()
        return data, {
            "confirm": True,
            "token": data["token"],
            "expires": data["expires"],
        }

    def test_roundtrip(self):
        a, b = self.export(), self.export()
        self.assertNotEqual(a, b)
        for data in (PASSWORD.encode(), FILE, self.jpeg, "Синтетика".encode()):
            self.assertNotIn(data, a)
        plain = p._open(PASSWORD, a)
        self.assertNotIn(b"SECRET", plain)
        self.assertNotIn(PASSWORD.encode(), plain)
        data, confirm = self.preview(a)
        self.assertEqual(
            data["counts"],
            dict(
                space=2,
                chat=2,
                job=4,
                photo=1,
                file=1,
                entry=2,
                skill=1,
                global_entries=1,
            ),
        )
        self.assertFalse(data["duplicate"])
        self.assertNotIn("Ответ", str(data))
        with self.db.connect() as c:
            self.assertEqual(c.scalar(text("SELECT count(*) FROM portable_imports")), 0)
            self.assertEqual(c.scalar(text("SELECT count(*) FROM chats")), 2)
        self.assertFalse(self.post("import", a, **confirm).json()["duplicate"])
        self.assertTrue(self.post("import", a, **confirm).json()["duplicate"])
        self.assertTrue(self.preview(b)[0]["duplicate"])
        with self.db.connect() as c:
            self.assertEqual(c.scalar(text("SELECT count(*) FROM chats")), 4)
            cid, sid, instructions = c.execute(
                text(
                    "SELECT id,space_id,instructions FROM chats WHERE title='Синтетика' AND id<>'a'"
                )
            ).one()
            self.assertNotEqual(sid, "s")
            self.assertEqual(
                c.scalar(text("SELECT name FROM spaces WHERE id=:s"), {"s": sid}),
                "Работа",
            )
            self.assertEqual(instructions, "")
            rows = c.execute(
                text(
                    "SELECT status,result,image,created_at FROM jobs WHERE chat_id=:i ORDER BY seq"
                ),
                {"i": cid},
            ).all()
            self.assertEqual(
                [x.status for x in rows], ["done", "cancelled", "cancelled", "failed"]
            )
            self.assertEqual(rows[0].result, "Ответ")
            self.assertEqual(
                rows[0].created_at,
                c.scalar(text("SELECT created_at FROM jobs WHERE id='one'")),
            )
            self.assertEqual(rows[0].image, self.jpeg)
            self.assertEqual(
                c.execute(
                    text(
                        "SELECT body,preview,excerpt FROM space_files WHERE chat_id=:i"
                    ),
                    {"i": cid},
                ).one(),
                (FILE, "abc\nxyz\n", ""),
            )
            self.assertEqual(
                c.execute(
                    text(
                        "SELECT chat_id,kind,enabled,relevant FROM library_entries WHERE id NOT IN ('g','local') ORDER BY kind"
                    )
                ).all(),
                [(None, "memory", False, False), (cid, "skill", False, True)],
            )
            self.assertEqual(
                c.scalar(text("SELECT count(*) FROM library_entries WHERE enabled")), 2
            )
            self.assertEqual(c.scalar(text("SELECT count(*) FROM portable_imports")), 1)

    def test_scopes(self):
        a = self.export("chat", "a")
        info, _ = self.preview(a)
        self.assertEqual(info["names"], ["Работа"])
        self.assertEqual(info["titles"], ["Синтетика"])
        self.assertEqual(info["counts"]["global_entries"], 0)
        self.assertEqual(info["counts"]["entry"], 1)
        info, _ = self.preview(self.export("global"))
        self.assertEqual(info["counts"]["entry"], 1)
        self.assertEqual(info["counts"]["chat"], 0)
        self.assertEqual(
            self.post("export", scope="chat", chat_id="missing").status_code, 404
        )

    def test_auth_bounds_and_confirmation(self):
        for action in ("export", "preview", "import"):
            self.assertEqual(self.post(action, headers={"x-test": ""}).status_code, 401)
        self.assertEqual(
            self.post(
                "export", password="short", scope="all", chat_id=None
            ).status_code,
            422,
        )
        self.assertEqual(
            self.post("preview", b"x" * (p.MAX_ARCHIVE + 1)).status_code, 413
        )
        with patch.object(p, "MAX_ARCHIVE", 120):
            self.assertEqual(
                self.post("export", scope="all", chat_id=None).status_code, 413
            )
        a = self.export()
        r = self.post("preview", a, password="неправильный пароль")
        self.assertEqual(r.status_code, 422)
        self.assertNotIn("неправильный пароль", r.text)
        altered = a[:-1] + bytes([a[-1] ^ 1])
        damaged = self.post("preview", altered)
        self.assertEqual(damaged.status_code, 422)
        self.assertEqual(damaged.json(), r.json())
        self.assertEqual(self.post("preview", b"not a PWA file").status_code, 422)
        self.assertEqual(self.post("import", a).status_code, 409)
        _, confirm = self.preview(a)
        self.assertEqual(self.post("import", altered, **confirm).status_code, 409)
        self.assertEqual(
            self.post("import", a, headers={"x-test": "other"}, **confirm).status_code,
            409,
        )
        self.assertEqual(
            self.post("import", a, **dict(confirm, confirm=False)).status_code, 409
        )
        with patch.object(p.time, "time", return_value=confirm["expires"] + 1):
            self.assertEqual(self.post("import", a, **confirm).status_code, 409)

    def test_rollback_and_capacity_recheck(self):
        a = self.export()
        _, confirm = self.preview(a)
        with self.db.begin() as c:
            c.execute(
                text(
                    "INSERT INTO spaces SELECT 'extra'||i, 'x' FROM generate_series(1,98) i"
                )
            )
        self.assertEqual(self.post("import", a, **confirm).status_code, 409)
        with self.db.begin() as c:
            c.execute(text("DELETE FROM spaces WHERE name='x'"))
        with patch.object(
            library, "_insert", side_effect=HTTPException(409, "synthetic")
        ):
            self.assertEqual(self.post("import", a, **confirm).status_code, 409)
        with self.db.connect() as c:
            for table, n in [
                ("spaces", 2),
                ("chats", 2),
                ("jobs", 7),
                ("space_files", 1),
                ("portable_imports", 0),
            ]:
                self.assertEqual(c.scalar(text("SELECT count(*) FROM " + table)), n)
        self.assertFalse(self.post("import", a, **confirm).json()["duplicate"])

    def test_pdf_and_assistant_history(self):
        pdf = PdfWriter()
        pdf.add_blank_page(width=72, height=72)
        buf = io.BytesIO()
        pdf.write(buf)
        with self.db.begin() as c:
            c.execute(
                text(
                    "INSERT INTO space_files(id,chat_id,name,body,preview) VALUES('pdf','a','doc.pdf',:pdf,'')"
                ),
                {"pdf": buf.getvalue()},
            )
            c.execute(
                text(
                    "INSERT INTO jobs(id,chat_id,prompt,result,status) VALUES('reply','a','','Ответ','done')"
                )
            )
        a = self.export("chat", "a")
        info, confirm = self.preview(a)
        self.assertEqual(info["counts"]["file"], 2)
        self.assertEqual(self.post("import", a, **confirm).status_code, 200)
        with self.db.connect() as c:
            self.assertEqual(
                c.scalar(
                    text(
                        "SELECT body FROM space_files WHERE id<>'pdf' AND name='doc.pdf'"
                    )
                ),
                buf.getvalue(),
            )
            self.assertEqual(
                c.scalar(
                    text(
                        "SELECT count(*) FROM jobs WHERE prompt='' AND result='Ответ' AND status='done'"
                    )
                ),
                2,
            )

    def test_reject_bad_records(self):
        chat = line(type="chat", id="a", title="Test", space_id=None)
        job = dict(
            type="job",
            chat_id="a",
            prompt="ok",
            result="ok",
            status="done",
            created_at="2025-01-01T01:02:03+00:00",
            size=0,
        )
        f = dict(
            type="file",
            chat_id="a",
            name="ok.txt",
            size=3,
            created_at=job["created_at"],
        )
        for tail in [
            chat,
            b'{"type":"chat","type":"chat"}\n',
            line(type="schedule"),
            line(**dict(job, status="queued")),
            line(**dict(job, prompt="/sh\nno")),
            line(**dict(job, prompt="\x00")),
            line(**dict(job, chat_id="unknown")),
            line(**dict(job, size=True)),
            line(**dict(job, size=5)) + b"xx",
            line(**dict(job, size=3)) + b"xyz",
            line(**dict(job, script=True)),
            line(**dict(f, name="../x.txt")) + b"abc",
            line(**dict(f, name="run.exe")) + b"abc",
            line(**f) + b"a\x00c",
            line(
                type="entry",
                kind="skill",
                enabled=True,
                chat_id=None,
                title="t",
                body="b",
                relevant=True,
            ),
        ]:
            with self.subTest(tail=tail), self.assertRaises(HTTPException):
                p._validate(chat + tail)


if __name__ == "__main__":
    unittest.main()

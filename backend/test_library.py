"""Standalone with ../../v/bin/python -B test_library.py"""

import json
import tempfile
import unittest

import pgserver
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

import library

BASE = "/api/library"
NOTE = dict(
    kind="memory",
    title="Стиль",
    body="Пиши кратко",
    scope="global",
    enabled=True,
    relevant=False,
)
SKILL = dict(
    NOTE,
    kind="skill",
    title="Данные",
    body="Отчёты по продажам",
    scope="chat",
    relevant=True,
)


def owner(r: Request):
    if not r.headers.get("x-test"):
        raise HTTPException(401)


class Tests(unittest.TestCase):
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
            c.execute(text("CREATE TABLE chats(id text PRIMARY KEY)"))
            c.execute(text("INSERT INTO chats VALUES ('a'),('b')"))
            library.init(c)
            library.init(c)
        app = FastAPI()
        library.install(app, cls.db, owner)
        cls.api = TestClient(app, headers={"x-test": "owner"})
        cls.addClassCleanup(cls.api.close)

    def setUp(self):
        with self.db.begin() as c:
            c.execute(text("TRUNCATE memory_vectors, library_entries"))

    def ctx(self, cid="a", prompt="Отчёты"):
        with self.db.connect() as c:
            return library.context(c, cid, prompt)

    def test_auth_validation(self):
        for method, path in [
            ("GET", ""),
            ("GET", "/export"),
            ("POST", "/import"),
            ("POST", ""),
            ("PUT", "/id"),
            ("PATCH", "/id"),
            ("GET", "/id"),
            ("DELETE", "/id"),
        ]:
            self.assertEqual(
                self.api.request(
                    method, BASE + path, headers={"x-test": ""}
                ).status_code,
                401,
            )
        for row in [
            SKILL,
            dict(NOTE, body=" "),
            dict(NOTE, title="\x00"),
            dict(NOTE, body="x" * 16001),
            dict(NOTE, enabled="false"),
        ]:
            self.assertEqual(self.api.post(BASE, json=row).status_code, 422)
        self.assertEqual(
            self.api.post(BASE + "?chat_id=x", json=SKILL).status_code, 422
        )
        self.assertEqual(self.ctx(), "")

    def test_lifecycle(self):
        r = self.api.post(BASE + "?chat_id=a", json=SKILL)
        self.assertEqual(r.status_code, 201)
        path = BASE + "/" + r.json()["id"]
        self.assertEqual(self.ctx("b"), "")
        self.assertEqual(self.ctx(prompt="другое"), "")
        self.assertIn(SKILL["body"], self.ctx())
        for method, payload in [
            ("GET", None),
            ("PUT", NOTE),
            ("PATCH", {"enabled": False}),
            ("DELETE", None),
        ]:
            self.assertEqual(
                self.api.request(method, path + "?chat_id=b", json=payload).status_code,
                404,
            )
        self.assertEqual(
            len(self.api.get(BASE, params={"chat_id": "a", "q": "ПРОДАЖ"}).json()), 1
        )
        self.assertFalse(
            self.api.patch(path + "?chat_id=a", json={"enabled": False}).json()[
                "enabled"
            ]
        )
        self.assertEqual(self.ctx(), "")
        self.assertEqual(
            self.api.put(path + "?chat_id=a", json=NOTE).json()["scope"], "global"
        )
        self.assertIn(NOTE["body"], self.ctx("b"))
        self.assertEqual(self.api.get(path).json()["title"], NOTE["title"])
        self.assertEqual(self.api.delete(path).status_code, 204)
        self.assertEqual(self.ctx(), "")

    def test_archive(self):
        data = {"version": 1, "entries": [NOTE, dict(SKILL, enabled=False)]}
        self.assertEqual(self.api.post(BASE + "/import", json=data).status_code, 422)
        self.assertEqual(self.api.get(BASE).json(), [])
        self.assertEqual(
            self.api.post(BASE + "/import?chat_id=a", json=data).json()["count"], 2
        )
        archive = self.api.get(BASE + "/export?chat_id=a").json()
        self.assertCountEqual(archive["entries"], data["entries"])
        self.assertEqual(
            self.api.get(BASE + "/export?chat_id=b").json()["entries"], [NOTE]
        )
        self.assertEqual(
            self.api.post(BASE + "/import?chat_id=b", json=archive).status_code, 200
        )
        self.assertEqual(len(self.api.get(BASE + "?chat_id=b").json()), 3)
        self.assertEqual(
            self.api.post(
                BASE + "/import", json={"version": 1, "entries": [NOTE] * 200}
            ).status_code,
            409,
        )

    def test_budget(self):
        self.api.post(BASE, json=dict(NOTE, body='"\n' * 7999))
        self.api.post(BASE + "?chat_id=a", json=SKILL)
        ctx = self.ctx()
        self.assertLessEqual(len(ctx), 10000)
        rows = [json.loads(s) for s in ctx.split("\n") if s.startswith("{")]
        self.assertEqual(rows[0]["kind"], "skill")
        self.assertTrue(rows[1]["truncated"])


if __name__ == "__main__":
    unittest.main()

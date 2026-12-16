"""Run with ../../v/bin/python -B test_bundles.py -v. Uses isolated PostgreSQL."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pgserver
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

import bundles
import library

BASE = "/api/bundles"
DOC = {
    "format": "pebble-skill-1",
    "title": "Reports",
    "files": [
        {"name": "SKILL.md", "text": "Give a summary."},
        {"name": "references/prices.txt", "text": "Price: 100 ₽"},
    ],
}
NEW = dict(DOC, title="New reports")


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
            library.init(c)
            bundles.init(c)
            bundles.init(c)
        app = FastAPI()
        library.install(app, cls.db, owner)
        bundles.install(app, cls.db, owner)
        cls.api = TestClient(app, headers={"x-test": "owner"})
        cls.addClassCleanup(cls.api.close)

    def setUp(self):
        with self.db.begin() as c:
            c.execute(text("DELETE FROM chats"))
            c.execute(text("INSERT INTO chats VALUES ('a'),('b')"))

    def req(self, method, path="", code=200, cid="a", **kw):
        url = BASE + path + ("&" if "?" in path else "?") + "chat_id=" + cid
        r = self.api.request(method, url, **kw)
        self.assertEqual(r.status_code, code, r.text)
        if code != 204:
            return r.json()

    def create(self):
        return "/" + self.req("POST", "/import", 201, json=DOC)["id"]

    def entries(self, cid="a"):
        return self.api.get("/api/library?chat_id=" + cid).json()

    def test_scope_and_auth(self):
        p = self.create()
        self.assertEqual(self.api.get(BASE).status_code, 422)
        self.req("POST", code=404, cid="missing", json=DOC)
        self.assertEqual(self.req("GET", cid="b"), [])
        for method, path in [
            ("GET", ""),
            ("POST", ""),
            ("POST", "/import"),
            ("GET", p),
            ("GET", p + "/export"),
            ("PUT", p + "?base=1"),
            ("DELETE", p + "?base=1"),
            ("POST", p + "/rollback?base=1&revision=1"),
            ("POST", p + "/activate?base=1"),
            ("POST", p + "/deactivate?base=1"),
        ]:
            self.req(method, path, 401, headers={"x-test": ""})
            if path.startswith(p):
                self.req(method, path, 404, cid="b", json=NEW)

    def test_lifecycle(self):
        p = self.create()
        self.assertEqual(self.entries(), [])
        self.assertEqual(self.req("GET")[0]["count"], 2)
        self.req("POST", p + "/activate?base=1")
        entry = self.entries()[0]
        self.assertTrue(entry["enabled"] and entry["relevant"])
        self.assertEqual(entry["kind"], "skill")
        self.assertEqual(self.entries("b"), [])
        with self.db.connect() as c, patch.dict(
            "os.environ", {"MEMORY_EMBEDDING_KEY": ""}
        ):
            self.assertIn("Price: 100 ₽", library.context(c, "a", "Reports"))
        changed = self.req("PUT", p + "?base=1", json=NEW)
        self.assertEqual(changed["published"], 1)
        self.assertEqual(self.entries(), [entry])
        self.req("POST", p + "/activate?base=2")
        self.assertEqual(self.entries()[0]["id"], entry["id"])
        self.req("GET", p + "?revision=3", 404)
        self.req("PUT", p + "?base=1", 409, json=DOC)
        self.req("POST", p + "/activate?base=1", 409)
        rollback = self.req("POST", p + "/rollback?base=2&revision=1")
        self.assertEqual(rollback["history"][0]["restored_from"], 1)
        self.assertEqual(rollback["head"], 3)
        self.assertEqual(rollback["package"], DOC)
        self.assertEqual(self.entries()[0]["title"], NEW["title"])
        self.req("POST", p + "/deactivate?base=3")
        self.assertFalse(self.entries()[0]["enabled"])
        archive = self.req("GET", p + "/export?revision=2")
        self.assertEqual(archive, NEW)
        copy = self.req("POST", "/import", 201, cid="b", json=archive)
        self.assertEqual(copy["head"], 1)
        self.assertFalse(copy["enabled"])
        self.assertEqual(self.entries("b"), [])
        self.req("DELETE", p + "?base=3", 204)
        self.assertEqual(self.entries(), [])
        self.req("GET", p, 404)

    def test_validation(self):
        for name in [
            "references/../abc.md",
            "a.py",
            "references/file.sh",
            "references/report.md.exe",
            "references/a/b.txt",
            "references/\\bad.md",
            "SKILL.md",
            "references/PRICES.txt",
        ]:
            self.req(
                "POST",
                "/import",
                422,
                json=dict(DOC, files=DOC["files"] + [dict(name=name, text="x")]),
            )
        for data in [
            dict(DOC, enabled=True),
            dict(DOC, title=""),
            dict(DOC, files=[]),
            dict(DOC, files=DOC["files"][1:]),
            dict(DOC, files=[dict(name="SKILL.md", text="\x00")]),
            dict(
                DOC,
                files=[
                    dict(name="SKILL.md", text="x" * 8000),
                    dict(name="references/a.md", text="a" * 1000),
                ],
            ),
        ]:
            self.req("POST", code=422, json=data)
        for data in [b"\xff", b'{"title":"a","title":"b"}', b"[" * 2000]:
            self.req("POST", code=422, content=data)
        self.req("POST", code=413, content="x" * 131073)
        self.assertEqual(self.req("GET"), [])

    def test_manual_edit_is_preserved(self):
        p = self.create()
        self.req("POST", p + "/activate?base=1")
        eid = self.entries()[0]["id"]
        url = "/api/library/" + eid + "?chat_id=a"
        self.api.patch(url, json={"enabled": False}).raise_for_status()
        self.assertFalse(self.req("GET", p)["enabled"])
        self.api.put(
            url, json=dict(title="Manual", scope="chat", kind="skill", body="Keep")
        ).raise_for_status()
        self.assertTrue(self.req("GET", p)["detached"])
        self.req("POST", p + "/activate?base=1")
        self.assertEqual(len(self.entries()), 2)
        self.req("DELETE", p + "?base=1", 204)
        self.assertEqual(self.entries()[0]["body"], "Keep")

    def test_concurrent_writes_and_cascade(self):
        p = self.create()
        with ThreadPoolExecutor(2) as pool:
            statuses = list(
                pool.map(
                    lambda _: self.api.put(
                        BASE + p + "?chat_id=a&base=1", json=NEW
                    ).status_code,
                    range(2),
                )
            )
            self.assertCountEqual(statuses, [200, 409])
            list(pool.map(lambda _: self.req("POST", p + "/activate?base=2"), range(2)))
        self.assertEqual(len(self.entries()), 1)
        with self.db.begin() as c:
            c.execute(text("DELETE FROM chats WHERE id='a'"))
            self.assertEqual(
                c.execute(
                    text("SELECT count(*) FROM skill_bundle_versions")
                ).scalar_one(),
                0,
            )
        self.assertEqual(self.entries(), [])


if __name__ == "__main__":
    unittest.main()

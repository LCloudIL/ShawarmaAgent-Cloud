"""Offline integration checks against a disposable local PostgreSQL server."""

import tempfile
import unittest
from threading import Barrier, Event
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

try:
    import pgserver
except ImportError:
    pgserver = None
if __package__:
    from . import teams
else:
    import teams


@unittest.skipUnless(pgserver, "Install pgserver for local PostgreSQL")
class TeamTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            c.exec_driver_sql("CREATE TABLE chats(id text primary key)")
            c.exec_driver_sql(
                "CREATE TABLE jobs(seq bigserial,id text unique,chat_id text references chats,created_at timestamptz default now(),prompt text,status text)"
            )
            teams.init(c)
            teams.init(c)

    def setUp(self):
        with self.db.begin() as c:
            c.exec_driver_sql("TRUNCATE ai_profiles,chats CASCADE")
            c.exec_driver_sql("INSERT INTO chats VALUES('a'),('b')")
            c.exec_driver_sql(
                "INSERT INTO jobs(id,chat_id,prompt,status) VALUES('job','a','prompt','running')"
            )
        app = FastAPI()

        def owner():
            raise HTTPException(401)

        teams.install(app, self.db, owner)
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.assertEqual(self.api.get("/api/teams").status_code, 401)
        app.dependency_overrides[owner] = lambda: True
        self.messages = [{"role": "user", "content": "prompt"}]
        self.ids = [self.create(name=n, instructions="do " + n) for n in ["one", "two"]]
        self.group = self.create(name="group", members=self.ids)

    def create(self, **kw):
        r = self.api.post("/api/teams/profiles", json=kw)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["id"]

    def select(self, pid):
        self.assertEqual(
            self.api.put(
                "/api/teams/selection/a", json={"profile_id": pid}
            ).status_code,
            200,
        )

    def state(self, chat="a"):
        return self.api.get("/api/teams?chat_id=" + chat).json()

    def call(self, generate):
        return teams.run(self.db, "a", "job", self.messages, generate)

    def test_selection_and_passthrough(self):
        calls = []

        def fake(m):
            calls.append(m)
            return "ok"

        self.assertEqual(self.call(fake), "ok")
        self.assertEqual(calls, [self.messages])
        self.assertFalse(self.state()["trace"])
        self.select(self.ids[0])
        self.assertEqual(self.call(fake), "ok")
        self.assertEqual(calls[1][0], {"role": "system", "content": "do one"})
        self.assertFalse(self.state("b")["trace"])
        self.assertIsNone(self.state("b")["selected"])
        self.select(None)
        self.assertIsNone(self.state()["selected"])

    def test_parallel(self):
        self.select(self.group)
        sync = Barrier(2, timeout=3)

        def fake(m):
            role = m[0]["content"]
            if role.startswith("do "):
                sync.wait()
                return role + "!" * 5000
            self.assertIn("do one!", m[-1]["content"])
            self.assertIn("do two!", m[-1]["content"])
            self.assertNotIn("!" * 4001, m[-1]["content"])
            return "summary"

        self.assertEqual(self.call(fake), "summary")
        self.assertEqual(self.messages, [{"role": "user", "content": "prompt"}])
        rows = self.state()["trace"]
        self.assertEqual([r["name"] for r in rows], ["one", "two", "Synthesis"])
        self.assertEqual(len(rows[0]["output"]), 4000)

    def test_validation_rollback_delete(self):
        base = "/api/teams/profiles"
        for members in [
            self.ids[:1],
            self.ids * 2,
            [self.group, self.ids[0]],
            ["x" * 32, self.ids[0]],
            ["a" * 31 + str(i) for i in range(5)],
        ]:
            self.assertEqual(
                self.api.post(base, json=dict(name="bad", members=members)).status_code,
                422,
            )
        self.assertEqual(len(self.state()["profiles"]), 3)
        self.assertEqual(
            self.api.put(
                base + "/" + self.ids[0], json=dict(name="new", instructions="review")
            ).status_code,
            200,
        )
        self.assertEqual(self.api.delete(base + "/" + self.ids[0]).status_code, 409)
        self.select(self.group)
        self.assertEqual(self.api.delete(base + "/" + self.group).status_code, 200)
        self.assertIsNone(self.state()["selected"])

    def test_timeout(self):
        self.select(self.group)
        gate = Event()

        def fake(m):
            if m[0]["content"] == "do one":
                gate.wait(2)
            return "answer"

        try:
            with patch.object(teams, "ROUND_SECONDS", 0.15):
                self.assertIn("1 of 2", self.call(fake))
                self.assertFalse(gate.is_set())
        finally:
            gate.set()
        self.assertEqual(
            [s["status"] for s in self.state()["trace"]], ["timeout", "done"]
        )

    def test_failed_synthesis(self):
        self.select(self.group)

        def fake(m):
            if m[0]["content"].startswith("do "):
                return "answer"
            raise RuntimeError("upstream detail")

        self.assertIn("Synthesis unavailable", self.call(fake))
        self.assertNotIn("upstream detail", str(self.state()))
        self.assertEqual(self.state()["trace"][-1]["status"], "failed")

"""Offline tests using temporary PostgreSQL and a mocked text provider."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

try:
    import pgserver
except ImportError:
    pgserver = None

if __package__:
    from . import swarm, teams
else:
    import swarm, teams

q = swarm.q
models = swarm.models_ui
provider = models.provider


@unittest.skipUnless(pgserver, "Requires local pgserver")
class Sessions(unittest.TestCase):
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
            q(c, "CREATE TABLE chats(id text primary key)")
            q(
                c,
                """CREATE TABLE jobs(seq bigserial,id text unique,chat_id text references chats,prompt text,status text default 'queued',phase text,result text,started timestamptz,created_at timestamptz default now())""",
            )
            q(
                c,
                "CREATE TABLE space_files(id text primary key,chat_id text references chats,name text,preview text)",
            )
            teams.init(c)
            models.init(c)
            swarm.init(c)
            swarm.init(c)

    def setUp(self):
        with self.db.begin() as c:
            q(c, "TRUNCATE chats,ai_profiles CASCADE")
            q(c, "INSERT INTO chats VALUES('a'),('b')")
            q(
                c,
                "INSERT INTO ai_profiles VALUES('x','Agent X','Custom'),('g','Team',NULL)",
            )
            q(
                c,
                "INSERT INTO space_files VALUES('f','a','One','snapshot'),('z','b','Two','private')",
            )
        for name, value in [
            ("defaults", ("openai", "offline")),
            ("sources", {"default": "openai"}),
            ("generate", provider.Reply("answer", (100, 100))),
        ]:
            mock = patch.object(provider, name, return_value=value)
            self.addCleanup(mock.stop)
            self.fake = mock.start()
        app = FastAPI()

        def owner():
            raise HTTPException(401)

        swarm.install(app, self.db, owner)
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.base = "/api/swarm/a"
        self.assertEqual(self.api.get(self.base).status_code, 401)
        app.dependency_overrides[owner] = lambda: True
        self.consent = dict(
            profile=self.api.get(self.base).json()["model"]["profile"], consent=True
        )
        self.data = dict(
            **self.consent,
            goal="Objective",
            brief="Brief",
            agents=["x", "critic"],
            files=["f"]
        )

    def start(self):
        r = self.api.post(self.base, json=self.data)
        self.assertEqual(r.status_code, 201, r.text)
        self.sid = r.json()["id"]
        self.url = self.base + "/" + self.sid

    def turns(self):
        return self.api.get(self.base + "?session=" + self.sid).json()["current"][
            "turns"
        ]

    def dispatch(self):
        def enqueue(c, cid, prompt):
            jid = uuid4().hex
            q(
                c,
                "INSERT INTO jobs(id,chat_id,prompt) VALUES(:i,:cid,:p)",
                i=jid,
                cid=cid,
                p=prompt,
            )
            return jid

        with self.db.begin() as c:
            swarm.tick(c, enqueue)
            swarm.tick(c, enqueue)
            return q(
                c,
                "UPDATE jobs SET status='running',started=now() WHERE status='queued' RETURNING *",
            ).one_or_none()

    def ask(self, agent="x", question="Next?"):
        return self.api.post(
            self.url + "/ask", json=dict(**self.consent, agent=agent, question=question)
        )

    def test_parallel_isolation_and_summary(self):
        self.start()
        with self.db.begin() as c:
            q(c, "DELETE FROM ai_profiles")
            q(c, "DELETE FROM space_files")
        barrier = Barrier(2, timeout=3)

        def fake(messages):
            barrier.wait()
            return "X-only" if "Custom" in messages[0]["content"] else "Critic-only"

        self.fake.side_effect = fake
        job = self.dispatch()
        self.assertEqual(swarm.execute(self.db, job), "done")
        self.assertIsNone(swarm.execute(self.db, job))
        self.assertEqual([t["answer"] for t in self.turns()], ["X-only", "Critic-only"])
        self.fake.side_effect = None
        self.assertEqual(self.ask().status_code, 202)
        self.assertEqual(self.ask().status_code, 409)
        self.assertEqual(
            self.api.post(self.url + "/synthesis", json=self.consent).status_code, 409
        )
        self.assertEqual(swarm.execute(self.db, self.dispatch()), "done")
        context = str(self.fake.call_args)
        for token in ("X-only", "snapshot", "Brief", "Objective", "Custom", "Next?"):
            self.assertIn(token, context)
        for token in ("private", "Critic-only"):
            self.assertNotIn(token, context)
        self.assertEqual(
            self.api.post(self.url + "/synthesis", json=self.consent).status_code, 202
        )
        self.assertEqual(swarm.execute(self.db, self.dispatch()), "done")
        self.assertIn("Critic-only", str(self.fake.call_args))
        self.assertIn("Next?", str(self.fake.call_args))
        self.assertEqual(self.turns()[-1]["agent"], "summary")
        with self.db.begin() as c:
            self.assertEqual(models._totals(c, "a").calls, 4)
            self.assertNotIn("X-only", str(q(c, "SELECT * FROM jobs").all()))

    def test_scope_and_validation(self):
        for invalid in (
            dict(agents=["x"]),
            dict(agents=["x", "x"]),
            dict(agents=["x", "g"]),
            dict(files=["z"]),
            dict(goal="\x00"),
            dict(consent=False),
            dict(agents=list(swarm.DEFAULTS) + ["x"]),
            dict(files=["f", "f"]),
            dict(goal=" "),
        ):
            self.assertEqual(
                self.api.post(self.base, json={**self.data, **invalid}).status_code, 422
            )
        self.data.update(agents=list(swarm.DEFAULTS))
        self.start()
        self.assertEqual(
            self.api.get("/api/swarm/b?session=" + self.sid).status_code, 404
        )
        self.assertEqual(
            self.api.delete("/api/swarm/b/" + self.sid + "/pending").status_code, 404
        )
        self.assertEqual(self.ask("x").status_code, 422)
        self.assertEqual(self.api.delete(self.url + "/pending").json()["cancelled"], 4)
        self.assertIsNone(self.dispatch())
        self.fake.assert_not_called()

    def test_changed_profile_and_manual_command(self):
        self.start()
        with patch.object(provider, "defaults", return_value=("openai", "different")):
            self.assertEqual(swarm.execute(self.db, self.dispatch()), "failed")
            self.assertEqual(self.ask().status_code, 409)
        with self.db.begin() as c:
            q(c, "INSERT INTO jobs(id,chat_id,prompt) VALUES('manual','a','/swarm')")
        self.assertEqual(swarm.execute(self.db, self.dispatch()), "failed")
        self.fake.assert_not_called()

    def test_budget_and_late_result(self):
        with self.db.begin() as c:
            q(c, "INSERT INTO model_settings(chat_id,budget) VALUES('a',0.0002)")
            q(
                c,
                "INSERT INTO model_profiles VALUES('a','default','name','default','offline',1,1)",
            )
        self.start()
        self.assertEqual(swarm.execute(self.db, self.dispatch()), "done")
        self.assertEqual([t["status"] for t in self.turns()], ["done", "failed"])
        self.assertEqual(self.fake.call_count, 1)
        model = self.api.get(self.base).json()["model"]
        self.assertEqual(model["spent"], 0.0002)
        self.assertTrue(model["blocked"])

    def test_stop_in_flight(self):
        self.start()
        ready = Barrier(3, timeout=5)
        release = Event()

        def slow(m):
            ready.wait()
            release.wait(5)
            return "late"

        self.fake.side_effect = slow
        job = self.dispatch()
        with ThreadPoolExecutor(1) as pool:
            task = pool.submit(swarm.execute, self.db, job)
            try:
                ready.wait()
                self.assertEqual(
                    self.api.delete(
                        self.url + "/pending?turn=" + self.turns()[0]["id"]
                    ).json()["cancelled"],
                    1,
                )
            finally:
                release.set()
            self.assertEqual(task.result(), "done")
        self.assertEqual([t["answer"] for t in self.turns()], [None, "late"])
        self.assertEqual(self.ask().status_code, 202)
        job = self.dispatch()
        self.assertEqual(self.api.delete(self.url + "/pending").json()["cancelled"], 1)
        self.assertIsNone(swarm.execute(self.db, job))
        self.assertEqual(self.fake.call_count, 2)

    def test_recovery(self):
        self.start()
        job = self.dispatch()
        with self.db.begin() as c:
            q(c, "UPDATE jobs SET started=now()-interval '10 minutes'")
            q(c, "UPDATE swarm_turns SET status='running'")
        self.assertIsNone(self.dispatch())
        self.assertIsNone(swarm.execute(self.db, job))
        self.assertEqual([t["status"] for t in self.turns()], ["failed", "failed"])
        self.assertEqual(self.ask().status_code, 202)
        self.dispatch()
        with self.db.begin() as c:
            q(c, "UPDATE jobs SET status='cancelled' WHERE status='running'")
        self.assertIsNone(self.dispatch())
        self.assertEqual(self.turns()[-1]["status"], "cancelled")
        self.fake.assert_not_called()

    def test_dispatch_rollback_and_partial_failure(self):
        self.start()

        def interrupted(c, cid, prompt):
            q(c, "INSERT INTO jobs(id,chat_id,prompt) VALUES('rollback','a','/swarm')")
            raise RuntimeError("rollback")

        with self.assertRaises(RuntimeError), self.db.begin() as c:
            swarm.tick(c, interrupted)
        self.assertTrue(all(not t["job_id"] for t in self.turns()))

        def one_fails(messages):
            if "Custom" in messages[0]["content"]:
                raise RuntimeError("private provider detail")
            return "survivor"

        self.fake.side_effect = one_fails
        self.assertEqual(swarm.execute(self.db, self.dispatch()), "done")
        self.assertEqual([t["status"] for t in self.turns()], ["failed", "done"])
        self.assertNotIn("private provider detail", str(self.turns()))
        self.assertEqual(
            self.api.post(self.url + "/synthesis", json=self.consent).status_code, 409
        )

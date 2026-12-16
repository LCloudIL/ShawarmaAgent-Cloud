"""Integration tests with real PostgreSQL. Model traffic is never required."""

import os, tempfile, unittest
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
import pgserver
from sqlalchemy import create_engine
import missions, models_ui, provider, spaces, drive, lab
from test_inbox import owner, enqueue
from spaces import query as q


class Missions(unittest.TestCase):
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
        app = FastAPI()
        with cls.db.begin() as c:
            q(
                c,
                "CREATE TABLE chats(id text PRIMARY KEY,title text,updated timestamptz)",
            )
            q(
                c,
                "CREATE TABLE jobs(id text PRIMARY KEY,chat_id text references chats ON DELETE CASCADE,status text default 'queued',prompt text,phase text,result text)",
            )
            for module in (spaces, lab, drive, models_ui, missions):
                module.init(c)
                module.install(app, cls.db, owner)
        cls.ui = TestClient(app, headers={"x-owner": "1"})
        cls.addClassCleanup(cls.ui.close)

    def setUp(self):
        self.url = "/api/missions/a"
        with self.db.begin() as c:
            q(c, "TRUNCATE chats CASCADE")
            q(c, "INSERT INTO chats(id) VALUES('a'),('b')")
        self.goal = {
            "goal": "Compare the options",
            "consent": True,
            "profile": self.ui.get(self.url).json()["profile"],
        }
        self.plan = '{"steps":["Analysis","Conclusion"]}'

    def start(self, **kw):
        r = self.ui.post(self.url, json=dict(self.goal, **kw))
        self.assertEqual(r.status_code, 201)
        self.mid = r.json()["id"]

    def state(self):
        return self.ui.get(self.url).json()["missions"][0]

    def action(self, action, code=200, **kw):
        data = dict({"action": action, "revision": self.state()["revision"]}, **kw)
        r = self.ui.post(self.url + "/" + self.mid, json=data)
        self.assertEqual(r.status_code, code, r.text)

    def pending(self):
        with self.db.begin() as c:
            missions.tick(c, enqueue)
            missions.tick(c, enqueue)
            return q(
                c,
                "UPDATE jobs SET status='running' WHERE status='queued' RETURNING id,chat_id",
            ).one_or_none()

    def answer(self, value):
        job = self.pending()
        self.assertIsNotNone(job)
        with patch.object(provider, "generate", return_value=value) as mock:
            missions.execute(self.db, job)
            missions.execute(self.db, job)
            self.assertEqual(mock.call_count, 1)
            return str(mock.call_args.args[0])

    def approved(self):
        self.start()
        self.answer(self.plan)
        self.action("approve", steps=self.state()["steps"])

    def test_isolation(self):
        self.assertEqual(
            self.ui.get(self.url, headers={"x-owner": ""}).status_code, 401
        )
        self.assertEqual(
            self.ui.post(self.url, json=dict(self.goal, consent=False)).status_code, 422
        )
        self.assertEqual(
            self.ui.post(self.url, json=dict(self.goal, profile="changed")).status_code,
            409,
        )
        doc = self.ui.post(
            "/api/drive/b/files", json=dict(name="test.txt", text="only B")
        ).json()
        self.assertEqual(
            self.ui.post(self.url, json=dict(self.goal, files=[doc["id"]])).status_code,
            404,
        )

    def test_snapshot_checkpoint(self):
        doc = self.ui.post(
            "/api/drive/a/files", json=dict(name="note.txt", text="original")
        ).json()
        self.start(files=[doc["id"]])
        self.ui.put(
            "/api/drive/a/files/" + doc["id"],
            json=dict(rev=doc["rev"], text="new value"),
        )
        prompt = self.answer(self.plan)
        self.assertIn("original", prompt)
        self.assertNotIn("new value", prompt)
        self.assertIsNone(self.pending())
        self.action("approve", 409, steps=["x"], revision=1)
        self.action("approve", steps=["Review", "Report"])
        self.answer("fact A")
        self.db.dispose()
        with self.db.begin() as c:
            missions.init(c)
        self.assertEqual(self.state()["results"], ["fact A"])
        self.assertIn("fact A", self.answer("# Done"))
        m = self.state()
        self.assertEqual(m["calls"], 3)
        self.assertEqual(m["status"], "done")
        self.assertIsNone(self.pending())
        self.assertEqual(
            self.ui.get("/api/drive/a/files/" + m["output"]).json()["text"], "# Done"
        )

    def test_pause_adjust(self):
        self.approved()
        self.answer("draft")
        job = self.pending()

        def pause(*args):
            self.action("pause")
            return "late"

        with patch.object(provider, "generate", side_effect=pause):
            missions.execute(self.db, job)
        self.assertEqual(self.state()["results"], ["draft"])
        self.action("adjust", feedback="Shorter")
        self.answer('["Check","Summary"]')
        self.assertEqual(self.state()["steps"][0], "Analysis")
        self.action("adjust", 422, feedback="Differently")
        self.action("approve", 422, steps=["replacement", "new"])
        self.action("approve", steps=self.state()["steps"])
        self.action("pause")
        self.action("resume")
        self.action("cancel")
        self.assertIsNone(self.pending())

    def test_interrupted_call(self):
        self.approved()
        self.answer("first")
        job = self.pending()
        with self.db.begin() as c:
            self.assertTrue(missions.claim(c, job))
            q(c, "UPDATE jobs SET status='failed' WHERE id=:i", i=job.id)
        self.assertIsNone(self.pending())
        self.assertEqual(self.state()["status"], "failed")
        self.action("retry")
        self.answer("final")
        self.assertEqual(self.state()["results"], ["first", "final"])
        self.assertEqual(self.state()["calls"], 4)

    def test_budget(self):
        self.start()
        for n in range(10):
            self.answer("not-json")
            self.assertEqual(self.state()["status"], "failed")
            self.action("retry", 200 if n < 9 else 409)
        self.assertIsNone(self.pending())

    def test_changed_model(self):
        self.approved()
        job = self.pending()
        with patch.dict(os.environ, AI_MODEL="other"), patch.object(
            provider, "generate"
        ) as ai:
            missions.execute(self.db, job)
            ai.assert_not_called()
            self.assertEqual(self.state()["status"], "failed")
            self.action("retry", 409)

    def test_full_drive_retains_result(self):
        self.approved()
        self.answer("fact")
        with self.db.begin() as c:
            q(
                c,
                "INSERT INTO space_files(id,chat_id,name,body,preview) SELECT i::text,'a','x.txt','x','x' FROM generate_series(1,20) i",
            )
        self.answer("conclusion")
        self.assertEqual(self.state()["results"][-1], "conclusion")
        self.assertEqual(self.state()["output"], "")
        self.assertTrue(self.state()["error"])

"""Exercise folder rules against a disposable real PostgreSQL, no provider access."""

import os, tempfile, unittest
from unittest.mock import patch
from uuid import uuid4
import pgserver
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
import inbox, drive, lab, spaces, models_ui, tools_runtime, provider
from spaces import query as q


def owner(r: Request):
    if r.headers.get("x-owner") != "1":
        raise HTTPException(401)


def enqueue(c, cid, prompt):
    jid = uuid4().hex
    q(
        c,
        "INSERT INTO jobs(id,chat_id,prompt) VALUES(:j,:cid,:p)",
        j=jid,
        cid=cid,
        p=prompt,
    )
    return jid


class InboxTest(unittest.TestCase):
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
                "CREATE TABLE chats(id text primary key,title text,updated timestamptz)",
            )
            q(
                c,
                "CREATE TABLE jobs(seq bigserial,id text primary key,chat_id text references chats(id) ON DELETE CASCADE, prompt text, status text DEFAULT 'queued',phase text,result text,created_at timestamptz default now())",
            )
            for module in [spaces, lab, drive, models_ui, tools_runtime, inbox]:
                module.init(c)
                module.install(app, cls.db, owner)
            inbox.init(c)
        cls.ui = TestClient(app, headers={"x-owner": "1"})
        cls.addClassCleanup(cls.ui.close)

    def setUp(self):
        self.path = "/api/inbox/a"
        with self.db.begin() as c:
            q(c, "TRUNCATE chats CASCADE")
            q(c, "INSERT INTO chats(id) VALUES('a'),('b')")
        self.folder = self.ui.post(
            "/api/drive/a/folders", json={"name": "Receipts"}
        ).json()["id"]
        self.doc = self.ui.post(
            "/api/drive/a/files",
            json=dict(name="data.txt", folder=self.folder, text="Price: 425"),
        ).json()
        self.base = {"folder": self.folder, "limit": 3}
        self.agent = dict(
            self.base,
            mode="agent",
            goal="Add up the amounts",
            consent=True,
            profile=self.state()["profile"],
        )

    def state(self):
        return self.ui.get(self.path).json()

    def run_next(self):
        with self.db.begin() as c:
            q(c, "update inbox_rules set due=now()")
            inbox.tick(c, enqueue)
            return q(
                c,
                "UPDATE jobs SET status='running' WHERE status='queued' RETURNING id,chat_id",
            ).one_or_none()

    def output(self):
        with self.db.connect() as c:
            return (
                q(c, "SELECT preview FROM space_files WHERE drive_folder IS NULL")
                .scalars()
                .all()
            )

    def test_only_consented_chat(self):
        self.assertEqual(
            self.ui.get(self.path, headers={"x-owner": "no"}).status_code, 401
        )
        self.assertEqual(self.ui.post("/api/inbox/b", json=self.base).status_code, 404)
        for item in [
            dict(self.agent, consent=False),
            dict(self.agent, profile="other"),
            dict(self.agent, limit=11),
            dict(self.agent, goal=""),
        ]:
            self.assertEqual(self.ui.post(self.path, json=item).status_code, 422)
        self.assertFalse(self.state()["rules"])

    def test_dedupe_and_edit(self):
        self.assertEqual(self.ui.post(self.path, json=self.base).status_code, 201)
        self.assertEqual(self.ui.post(self.path, json=self.base).status_code, 409)
        job = self.run_next()
        self.assertIsNone(self.run_next())
        with patch.object(provider, "generate") as ai:
            self.assertEqual(inbox.execute(self.db, job), "done")
            self.assertIsNone(self.run_next())
            self.assertEqual(self.output(), ["Price: 425"])
            ai.assert_not_called()
        self.assertTrue(
            self.ui.put(
                "/api/drive/a/files/" + self.doc["id"],
                json=dict(rev=self.doc["rev"], text="Price: 525"),
            ).is_success
        )
        job = self.run_next()
        self.assertEqual(inbox.execute(self.db, job), "done")
        self.assertEqual(len(self.output()), 2)
        self.assertEqual(self.state()["rules"][0]["remaining"], 1)

    def test_tool_and_quota(self):
        self.ui.post(self.path, json=dict(self.agent, limit=1))
        job = self.run_next()
        with patch.object(
            provider,
            "generate",
            side_effect=['{"tool":"calculate","args":{"expr":"425*2"}}', "Total: 850"],
        ) as ai:
            self.assertEqual(inbox.handle(self.db, job), "done")
            self.assertEqual(ai.call_count, 2)
            self.assertIn("850", str(ai.call_args.args[0]))
            self.assertIn("425", str(ai.call_args.args[0]))
            self.assertIn("850", self.output()[0])
            self.assertEqual(self.state()["runs"][0]["tools"], ["calculate"])
        self.assertIsNone(self.run_next())
        self.assertEqual(self.state()["rules"][0]["remaining"], 0)

    def test_stop_in_flight(self):
        rule = self.ui.post(self.path, json=self.agent).json()["id"]
        job = self.run_next()

        def stop(*a):
            self.assertTrue(self.ui.delete(self.path + "/" + rule).is_success)
            return "cancelled"

        with patch.object(provider, "generate", side_effect=stop):
            self.assertIsNone(inbox.execute(self.db, job))
        self.assertEqual(self.state()["runs"][0]["status"], "cancelled")
        self.assertFalse(self.output())
        self.assertIsNone(self.run_next())

    def test_profile_change(self):
        self.ui.post(self.path, json=self.agent)
        job = self.run_next()
        with patch.dict(os.environ, AI_MODEL="changed"), patch.object(
            provider, "generate"
        ) as ai:
            self.assertEqual(inbox.execute(self.db, job), "failed")
            ai.assert_not_called()
        self.assertFalse(self.output())

    def test_trash_before_run(self):
        self.ui.post(self.path, json=self.agent)
        job = self.run_next()
        self.assertTrue(
            self.ui.delete("/api/spaces/chats/a/files/" + self.doc["id"]).is_success
        )
        self.assertEqual(
            self.ui.get("/api/drive/a").json()["trash"][0]["id"], self.doc["id"]
        )
        with patch.object(provider, "generate") as ai:
            self.assertEqual(inbox.execute(self.db, job), "failed")
            ai.assert_not_called()
        self.assertFalse(self.output())

    def test_table_recipe(self):
        import base64, csv_report

        data = dict(self.base, mode="csv")
        with patch.dict(os.environ, ENABLE_COMPUTE="0"):
            self.assertEqual(self.ui.post(self.path, json=data).status_code, 503)
        with patch.dict(os.environ, ENABLE_COMPUTE="1"):
            self.assertEqual(self.ui.post(self.path, json=data).status_code, 201)
            self.assertIsNone(self.run_next())
            csv = "Item;Amount;Paid\nTea;33,57;14\nCoffee;12,10;1\nJuice;-5,67;\n"
            self.assertTrue(
                self.ui.post(
                    "/api/drive/a/files",
                    json=dict(folder=self.folder, name="table.csv", text=csv),
                ).is_success
            )

            def mock(p):
                self.assertEqual(p["language"], "python")
                self.assertNotIn("Coffee", p["code"])
                self.assertEqual(set(p["inputs"]), {"input.csv"})
                result = csv_report.summary(
                    base64.b64decode(p["inputs"]["input.csv"]).decode()
                )
                return dict(
                    exit=0,
                    output="",
                    files={"summary.txt": base64.b64encode(result.encode()).decode()},
                )

            with patch.object(lab, "_exchange", side_effect=mock), patch.object(
                provider, "generate"
            ) as ai:
                self.assertEqual(inbox.handle(self.db, self.run_next()), "done")
                ai.assert_not_called()
            report = self.output()[0]
            self.assertIn("Sum: 40.00", report)
            self.assertIn("Sum: 15", report)
            self.assertIn("filled 2 of 3", report)

    def test_csv_file_on_local_python(self):
        import sys, subprocess, csv_report
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp, "input.csv")
            data.write_text("Item,Cost\nA,2.11\nB,3.32\n", encoding="utf8")
            cmd = [sys.executable, "-I", "-B", str(Path(csv_report.__file__).resolve())]
            subprocess.run(cmd, cwd=tmp, check=True, timeout=8)
            self.assertIn(
                "Sum: 5.43", Path(tmp, "summary.txt").read_text(encoding="utf8")
            )
            for bad in ["a,b\n1,2,3", "a;b,c\n1;2,3", ""]:
                with self.assertRaises(ValueError):
                    csv_report.summary(bad)

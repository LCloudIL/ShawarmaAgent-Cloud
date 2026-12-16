"""RC4: built-in seed agents, toggle, model chains with fallback."""

import json
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

try:
    import pgserver
except ImportError:
    pgserver = None
if __package__:
    from . import teams
else:
    import teams


@unittest.skipUnless(pgserver, "Install pgserver for local PostgreSQL")
class Rc4TeamsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(pg.get_uri().replace("postgresql://", "postgresql+psycopg://"))
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            c.exec_driver_sql("CREATE TABLE chats(id text primary key)")
            c.exec_driver_sql(
                "CREATE TABLE jobs(seq bigserial,id text unique,chat_id text references chats,"
                "created_at timestamptz default now(),prompt text,status text,ai_snapshot jsonb)")
            c.exec_driver_sql(
                "CREATE TABLE provider_connections(id text primary key,name text,kind text,"
                "base_url text,model text,api_key_enc bytea)")
            c.exec_driver_sql(
                "CREATE TABLE provider_models(provider_id text,model_id text,"
                "hidden boolean NOT NULL DEFAULT false,PRIMARY KEY(provider_id,model_id))")
            c.exec_driver_sql("INSERT INTO chats VALUES('chat1')")
            c.exec_driver_sql(
                "INSERT INTO provider_connections VALUES('p1','P','x','','m','\\x00'),"
                "('p2','P2','x','','m','\\x00')")
            c.exec_driver_sql(
                "INSERT INTO provider_models VALUES('p2','glm-5-3'),('p1','glm-5-3'),"
                "('p1','gpt-6-2-sol')")
            teams.init(c)
        app = FastAPI()
        teams.install(app, cls.db, lambda: True)
        cls.client = TestClient(app)

    def profiles(self):
        return self.client.get("/api/teams", params={"chat_id": "chat1"}).json()["profiles"]

    def test_01_seed_six_idempotent(self):
        names = [p["name"] for p in self.profiles()]
        for expected in ("Designer", "PWA Architect", "Reasoning Debugger",
                         "Coder Senior", "QA & Edge Audit", "Doc & Spec Digest"):
            self.assertIn(expected, names)
        with self.db.begin() as c:
            teams.init(c)  # second init must not duplicate or reset
        self.assertEqual(len([p for p in self.profiles() if p["builtin_key"]]), 6)

    def test_02_edit_and_disable_survive_seed_delete_tombstone_restore(self):
        qa = next(p for p in self.profiles() if p["builtin_key"] == "qa-edge-audit")
        r = self.client.put(f"/api/teams/profiles/{qa['id']}", json={
            "name": qa["name"], "instructions": "My instruction",
            "description": qa["description"], "enabled": False,
            "model_chain": ["glm-5-3"]})
        self.assertEqual(r.status_code, 200, r.text)
        with self.db.begin() as c:
            teams.init(c)
        qa2 = next(p for p in self.profiles() if p["builtin_key"] == "qa-edge-audit")
        self.assertFalse(qa2["enabled"])
        self.assertEqual(qa2["instructions"], "My instruction")
        self.assertEqual(qa2["model_chain"], ["glm-5-3"])
        # delete -> seed must not resurrect; restore brings it back
        self.assertEqual(self.client.delete(f"/api/teams/profiles/{qa['id']}").status_code, 200)
        with self.db.begin() as c:
            teams.init(c)
        self.assertNotIn("qa-edge-audit", [p["builtin_key"] for p in self.profiles()])
        r = self.client.post("/api/teams/restore-defaults")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("qa-edge-audit", r.json()["created"])
        self.assertIn("qa-edge-audit", [p["builtin_key"] for p in self.profiles()])

    def test_03_chain_resolution_and_fallback(self):
        doc = next(p for p in self.profiles() if p["builtin_key"] == "doc-spec-digest")
        self.client.put("/api/teams/selection/chat1",
                        json={"profile_id": doc["id"], "override_set": True})
        with self.db.begin() as c:
            snap = teams.snapshot_for_chat(c, "chat1")
        member = snap["members"][0]
        # chain gpt-6-2-sol (p1), glm-5-3 (first provider p1 by id order)
        self.assertEqual([x["model_id"] for x in member["candidates"]],
                         ["gpt-6-2-sol", "glm-5-3"])
        self.assertEqual(member["candidates"][1]["provider_id"], "p1")
        with self.db.begin() as c:
            c.execute(text("INSERT INTO jobs(id,chat_id,prompt,status,ai_snapshot) "
                           "VALUES('job1','chat1','hi','running',CAST(:s AS jsonb))"),
                      {"s": json.dumps(snap)})
        calls = []
        def generate(messages, model_override=None):
            calls.append(model_override)
            if model_override and model_override[1] == "gpt-6-2-sol":
                raise RuntimeError("provider down")
            return "answer"
        out = teams.run(self.db, "chat1", "job1",
                        [{"role": "user", "content": "hi"}], generate)
        self.assertEqual(out, "answer")
        self.assertEqual([c[1] for c in calls], ["gpt-6-2-sol", "glm-5-3"])
        with self.db.connect() as c:
            trace = c.execute(text("SELECT output FROM ai_trace WHERE job_id='job1'")).scalar()
        self.assertIn("fallback", trace)

    def test_04_chain_unavailable_falls_back_to_chat_model(self):
        coder = next(p for p in self.profiles() if p["builtin_key"] == "coder-senior")
        self.client.put("/api/teams/selection/chat1",
                        json={"profile_id": coder["id"], "override_set": True})
        with self.db.begin() as c:
            snap = teams.snapshot_for_chat(c, "chat1")
            c.execute(text("INSERT INTO jobs(id,chat_id,prompt,status,ai_snapshot) "
                           "VALUES('job2','chat1','hi','running',CAST(:s AS jsonb))"),
                      {"s": json.dumps(snap)})
        self.assertEqual(snap["members"][0]["candidates"], [])
        out = teams.run(self.db, "chat1", "job2",
                        [{"role": "user", "content": "hi"}],
                        lambda messages, model_override=None: "chat-model")
        self.assertEqual(out, "chat-model")
        with self.db.connect() as c:
            trace = c.execute(text("SELECT output FROM ai_trace WHERE job_id='job2'")).scalar()
        self.assertIn("chat model", trace)


if __name__ == "__main__":
    unittest.main()

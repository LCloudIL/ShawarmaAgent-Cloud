import tempfile
import unittest
from uuid import uuid4
from datetime import datetime, timezone
import pgserver
from sqlalchemy import create_engine
from fastapi import FastAPI
from fastapi.testclient import TestClient
from automations import q, init, install, tick, completed, next_fire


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


class TestRules(unittest.TestCase):
    def test_dst(self):
        def dt(value):
            return datetime.fromisoformat(value).replace(tzinfo=timezone.utc)

        def run(expr, start):
            return next_fire(expr, "America/New_York", dt(start))

        self.assertEqual(run("30 2 * * *", "2025-03-09"), dt("2025-03-10T06:30"))
        self.assertEqual(run("30 1 * * *", "2025-11-02"), dt("2025-11-02T05:30"))
        self.assertEqual(run("30 1 * * *", "2025-11-02T05:30"), dt("2025-11-03T06:30"))
        self.assertEqual(
            run("*/15 9,10 * * 1-5", "2025-03-07T16:00"), dt("2025-03-10T13:00")
        )

    def test_db(self):
        with tempfile.TemporaryDirectory() as tmp:
            pg = pgserver.get_server(tmp)
            db = create_engine(
                pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
            )
            try:
                with db.begin() as c:
                    q(
                        c,
                        "CREATE TABLE chats(id text primary key,title text,updated timestamptz)",
                    )
                    q(
                        c,
                        "INSERT INTO chats(id,title) VALUES('a','A'),('b','B'),('c','C')",
                    )
                    q(
                        c,
                        "CREATE TABLE jobs(seq bigserial,id text primary key,chat_id text,prompt text,status text default 'queued',result text,created_at timestamptz default now())",
                    )
                    init(c)
                    init(c)
                app = FastAPI()
                install(app, db, lambda: True)
                with TestClient(app) as client:
                    path = "/api/automations"

                    def add(cid, **params):
                        return client.post(
                            path, json=dict(chat_id=cid, prompt="hello", **params)
                        )

                    for cron in [
                        "60 * * * *",
                        "0 0 31 2 *",
                        "*/0 * * * *",
                        "* * * * * *",
                    ]:
                        self.assertEqual(add("a", cron=cron).status_code, 422)
                    self.assertEqual(
                        add("a", cron="* * * * *", tz="Foo/Bar").status_code, 422
                    )
                    rid = add("a", cron="* * * * *", remaining=1).json()["id"]
                    url = path + "/" + rid
                    self.assertTrue(client.patch(url, json={"paused": True}).is_success)
                    with db.begin() as c:
                        tick(c, enqueue)
                        self.assertIsNone(
                            q(c, "SELECT next_at FROM automations").scalar()
                        )
                    self.assertTrue(
                        client.patch(url, json={"paused": False}).is_success
                    )
                    self.assertTrue(
                        add(
                            "b", source_id="a", forward_result=True, remaining=2
                        ).is_success
                    )
                    self.assertTrue(add("c", source_id="b").is_success)
                    for src in "abc":
                        self.assertEqual(add("a", source_id=src).status_code, 409)
                    with db.begin() as c:
                        q(
                            c,
                            "UPDATE automations SET next_at=now()-interval '2 days' WHERE cron IS NOT NULL",
                        )
                        tick(c, enqueue)
                        tick(c, enqueue)
                        jid = q(
                            c,
                            "UPDATE jobs SET status='done',result='payload' RETURNING id",
                        ).scalar_one()
                        completed(c, "a", jid, "failed", enqueue)
                        self.assertEqual(q(c, "SELECT count(*) FROM jobs").scalar(), 1)
                        for _ in range(2):
                            completed(c, "a", jid, "done", enqueue)
                        b = q(
                            c,
                            "UPDATE jobs SET status='done' WHERE chat_id='b' RETURNING id,prompt",
                        ).one()
                        self.assertIn("payload", b.prompt)
                        completed(c, "b", b.id, "done", enqueue)
                    self.assertEqual(
                        client.patch(url, json={"paused": False}).status_code, 409
                    )
                    self.assertTrue(client.delete(url).is_success)
                    state = client.get(path).json()
                    self.assertEqual(
                        [r["chat_id"] for r in state["runs"]], ["c", "b", "a"]
                    )
                    self.assertEqual(len(state["rules"]), 2)
            finally:
                db.dispose()
                pg.cleanup()


if __name__ == "__main__":
    unittest.main()

import os
import tempfile
import unittest
from unittest.mock import patch

import pgserver
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError

import monitor


class MonitorTest(unittest.TestCase):
    def test_panel(self):
        with tempfile.TemporaryDirectory() as tmp:
            pg = pgserver.get_server(tmp)
            db = create_engine(
                pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
            )
            try:
                with db.begin() as c:
                    c.execute(
                        text(
                            """CREATE TABLE jobs(seq bigserial PRIMARY KEY, prompt text,
                        status text, result text, created_at timestamptz DEFAULT now(), started timestamptz)"""
                        )
                    )
                    monitor.pulse(c)  # before migration: transaction still usable
                    monitor.init(c)
                    monitor.init(c)
                    c.execute(
                        text(
                            """INSERT INTO jobs(prompt,status,result,started) VALUES
                        ('secret','done','secret',null), ('secret','queued',null,null),
                        ('/python secret','running',null,now()-interval '10 seconds'),
                        ('secret','running','secret',now()-interval '1 minute'),
                        ('secret','queued',null,null), ('secret','running',null,now()-interval '2 seconds')"""
                        )
                    )
                    c.execute(text("UPDATE jobs SET status='failed' WHERE seq=4"))
                    c.execute(text("UPDATE jobs SET status='cancelled' WHERE seq=5"))
                    c.execute(text("UPDATE jobs SET status='done' WHERE seq=6"))
                app = FastAPI()

                def owner():
                    raise HTTPException(401)

                monitor.install(app, db, owner)
                with TestClient(app) as client, patch.dict(
                    os.environ,
                    {
                        "REDIS_URL": "redis://secret",
                        "ENABLE_COMPUTE": "1",
                        "MCP_ENDPOINT": "secret",
                        "MCP_READ_TOOLS": "",
                    },
                    clear=True,
                ), patch("monitor.Redis.from_url") as redis:
                    path = "/api/monitor"
                    self.assertEqual(client.get(path).status_code, 401)
                    redis.assert_not_called()
                    app.dependency_overrides[owner] = lambda: "secret"
                    redis.return_value.__enter__.return_value.ping.return_value = True
                    res = client.get(path)
                    self.assertNotIn("secret", res.text)
                    self.assertNotIn("/proc", res.text)
                    data = res.json()
                    self.assertTrue(data["database"] and data["redis"])
                    self.assertTrue(data["services"]["compute"])
                    self.assertFalse(data["services"]["mcp"])
                    self.assertIsNone(data["worker"])
                    self.assertGreater(data["storage"]["jobs"], 0)
                    self.assertIsNone(data["storage"]["files"])
                    jobs = data["jobs"]
                    self.assertEqual(
                        jobs["counts"],
                        dict(queued=1, running=1, done=2, failed=1, cancelled=1),
                    )
                    self.assertEqual([j["seq"] for j in jobs["active"]], [3, 2])
                    self.assertEqual(jobs["active"][0]["kind"], "Python")
                    self.assertGreaterEqual(jobs["active"][0]["seconds"], 10)
                    self.assertGreaterEqual(jobs["failed"][0]["seconds"], 60)
                    self.assertGreaterEqual(jobs["recent"][0]["seconds"], 2)
                    self.assertIsNone(jobs["recent"][1]["seconds"])
                    self.assertIsNone(jobs["recent"][-1]["finished_at"])
                    with db.begin() as c:
                        monitor.pulse(c)
                        monitor.pulse(c)
                        c.execute(
                            text(
                                "INSERT INTO jobs(status,prompt) SELECT 'failed','secret' FROM generate_series(1,35)"
                            )
                        )
                    redis.side_effect = ValueError("secret")
                    data = client.get(path).json()
                    self.assertFalse(data["redis"])
                    self.assertGreaterEqual(data["worker"]["age"], 0)
                    self.assertEqual(len(data["jobs"]["failed"]), 20)
                    self.assertEqual(data["jobs"]["counts"]["failed"], 36)
                    self.assertEqual(
                        client.get(path).json()["worker"]["seen"],
                        data["worker"]["seen"],
                    )
                    with patch.object(
                        db, "connect", side_effect=SQLAlchemyError("secret")
                    ):
                        res = client.get(path)
                        self.assertNotIn("secret", res.text)
                        self.assertFalse(res.json()["database"])
                        self.assertIsNone(res.json()["jobs"])
            finally:
                db.dispose()
                pg.cleanup()


if __name__ == "__main__":
    unittest.main()

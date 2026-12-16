"""Offline; standalone ephemeral Postgres via pgserver, no real provider calls."""

import os
import tempfile
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

try:
    import pgserver
except ImportError:
    pgserver = None

if __package__:
    from . import models_ui as m, provider
else:
    import models_ui as m, provider


class Counts(unittest.TestCase):
    def test_reported(self):
        self.assertEqual(
            provider._usage(
                "gemini",
                {"usageMetadata": {"promptTokenCount": 4, "totalTokenCount": 11}},
            ),
            (4, 7),
        )
        self.assertEqual(
            provider._usage(
                "anthropic",
                {
                    "usage": {
                        "input_tokens": 2,
                        "output_tokens": 1,
                        "cache_read_input_tokens": 3,
                        "cache_creation_input_tokens": 4,
                    }
                },
            ),
            (9, 1),
        )
        for value in [None, -1, False, 2.5, "9"]:
            self.assertIsNone(
                provider._usage(
                    "openai",
                    {"usage": {"prompt_tokens": value, "completion_tokens": 1}},
                )
            )


@unittest.skipUnless(pgserver, "Install pgserver for database tests")
class Models(unittest.TestCase):
    def test_picker(self):
        with tempfile.TemporaryDirectory() as path, patch.dict(
            os.environ,
            {
                "AI_PROVIDER": "openai",
                "AI_MODEL": "demo",
                "AI_BASE_URL": "https://example.invalid",
                "AI_PROFILE_OPENAI_EXTRA_API_KEY": "some-secret",
            },
        ):
            pg = pgserver.get_server(path)
            db = create_engine(
                pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
            )
            try:
                with db.begin() as c:
                    m.q(c, "CREATE TABLE chats(id text primary key)")
                    m.q(c, "INSERT INTO chats VALUES('a'),('b')")
                    m.init(c)
                    m.init(c)

                def owner():
                    raise HTTPException(401)

                app = FastAPI()
                m.install(app, db, owner)
                with TestClient(app) as client:
                    path = "/api/models/a"
                    self.assertEqual(client.get(path).status_code, 401)
                    app.dependency_overrides[owner] = lambda: True
                    self.assertEqual(client.get("/api/models/missing").status_code, 404)
                    data = dict(
                        id="",
                        model="demo-2",
                        source="OPENAI_EXTRA",
                        input_rate="1.5",
                        output_rate=2,
                        budget="0.000019",
                    )
                    for extra in [
                        dict(source="SECRET_KEY"),
                        dict(budget=-1),
                        dict(base_url="https://example.org"),
                        dict(input_rate=None),
                    ]:
                        self.assertEqual(
                            client.put(path, json={**data, **extra}).status_code, 422
                        )
                    pid = client.put(path, json=data).json()["selected"]
                    self.assertNotIn("some-secret", client.get(path).text)
                    messages = [{"role": "user", "content": "hi"}]
                    reply = {
                        "choices": [{"message": {"content": "ok"}}],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 2},
                    }
                    with patch.object(
                        httpx, "post", return_value=httpx.Response(200, json=reply)
                    ) as post:
                        self.assertEqual(m.generate(db, "a", messages), "ok")
                        self.assertEqual(
                            post.call_args.args[0],
                            "https://api.openai.com/v1/chat/completions",
                        )
                        self.assertEqual(
                            post.call_args.kwargs["json"]["model"], "demo-2"
                        )
                        with self.assertRaises(m.BudgetError):
                            m.generate(db, "a", messages)
                        post.assert_called_once()
                    self.assertEqual(
                        client.get(path).json()["totals"]["spent"], 0.000019
                    )
                    self.assertEqual(client.delete(path + "/" + pid).status_code, 409)
                    data.update(id="default", budget=1)
                    self.assertTrue(client.put(path, json=data).is_success)
                    self.assertTrue(client.delete(path + "/" + pid).is_success)
                    with patch.object(provider, "generate", return_value="ok") as ai:
                        m.generate(db, "a", messages)
                        ai.assert_called_once_with(messages)
                        with self.assertRaises(m.BudgetError):
                            m.generate(db, "a", messages)
                        m.generate(db, "b", messages)
                    state = client.get(path).json()
                    self.assertTrue(state["blocked"])
                    self.assertEqual(state["totals"]["unknown"], 1)
                    self.assertEqual(state["totals"]["spent"], 0.000019)
            finally:
                db.dispose()
                pg.cleanup()


if __name__ == "__main__":
    unittest.main()

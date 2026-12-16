"""Offline contract tests for the official Meta Model API. Never contact Meta."""

import json, os, tempfile, unittest
from unittest.mock import patch
import pgserver, httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
import models_ui, provider, monitor


class Muse(unittest.TestCase):
    def setUp(self):
        var = patch.dict(
            os.environ,
            {
                "AI_PROVIDER": "openai",
                "AI_MODEL": "demo",
                "AI_BASE_URL": "https://elsewhere.invalid",
                "MUSE_API_KEY": "fixture-only",
                "AI_API_KEY": "different-fixture",
            },
            clear=True,
        )
        var.start()
        self.addCleanup(var.stop)
        fake = patch.object(provider.httpx, "post", autospec=True)
        self.post = fake.start()
        self.addCleanup(fake.stop)
        self.msg = [{"role": "user", "content": "Привет"}]
        self.reply = {
            "choices": [
                {
                    "finish_reason": "stop",
                    "message": {
                        "content": "Ответ",
                        "reasoning_content": "not for chat",
                    },
                }
            ],
            "usage": {
                "prompt_tokens": 6,
                "completion_tokens": 10,
                "completion_tokens_details": {"reasoning_tokens": 5},
            },
        }
        self.post.return_value = httpx.Response(200, json=self.reply)

    def test_profile(self):
        self.assertEqual(provider.sources()["muse_api"], "muse")
        for model in provider.MUSE_MODELS:
            result = provider.generate(self.msg, source="muse_api", model=model)
            self.assertEqual(result, "Ответ")
            self.assertEqual(result.tokens, (6, 10))
            args, kw = self.post.call_args
            self.assertEqual(args, ("https://api.meta.ai/v1/chat/completions",))
            self.assertEqual(kw["headers"], {"Authorization": "Bearer fixture-only"})
            self.assertFalse(kw["trust_env"])
            self.assertFalse(kw["follow_redirects"])
            self.assertEqual(kw["json"]["model"], model)
            self.assertEqual(kw["json"]["max_completion_tokens"], 4096)

    def test_primary(self):
        os.environ.update(
            AI_PROVIDER="muse", AI_MODEL="", AI_API_KEY="", AI_BASE_URL=""
        )
        self.assertEqual(provider.defaults(), ("muse", "muse-spark-1.3"))
        self.assertTrue(monitor._services()["model"])
        self.assertEqual(provider.generate(self.msg), "Ответ")
        self.assertNotIn("muse_api", provider.sources())

    def test_no_fallback(self):
        os.environ["AI_PROVIDER"] = "muse"
        os.environ["AI_MODEL"] = "muse-spark-1.3"
        with self.assertRaises(provider.ProviderError):
            provider.generate(self.msg)
        os.environ["AI_BASE_URL"] = ""
        with self.assertRaises(provider.ProviderError):
            provider.generate(self.msg, model="muse-spark-1.3-contributor")
        del os.environ["MUSE_API_KEY"]
        with self.assertRaises(provider.ProviderError):
            provider.generate(self.msg)
        self.post.assert_not_called()

    def test_image(self):
        provider.generate([dict(self.msg[0], image="anBlZw==")], source="muse_api")
        content = self.post.call_args.kwargs["json"]["messages"][-1]["content"]
        self.assertEqual(
            content[-1]["image_url"]["url"], "data:image/jpeg;base64,anBlZw=="
        )

    def test_error_or_truncated(self):
        for r in [
            httpx.Response(429, text="untrusted"),
            httpx.Response(
                200,
                json={
                    "choices": [
                        {"finish_reason": "length", "message": {"content": "partial"}}
                    ]
                },
            ),
            httpx.Response(200, json={}),
        ]:
            self.post.return_value = r
            with self.assertRaises(provider.ProviderError) as exc:
                provider.generate(self.msg, source="muse_api")
            self.assertNotIn("untrusted", str(exc.exception))
            self.assertNotIn("partial", str(exc.exception))

    def test_saved_source_ledger(self):
        with tempfile.TemporaryDirectory() as root:
            pg = pgserver.get_server(root)
            db = create_engine(
                pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
            )
            try:
                with db.begin() as c:
                    c.execute(text("CREATE TABLE chats(id text PRIMARY KEY)"))
                    c.execute(text("INSERT INTO chats VALUES ('a')"))
                    models_ui.init(c)
                app = FastAPI()
                models_ui.install(app, db, lambda: True)
                with TestClient(app) as api:
                    path = "/api/models/a"
                    info = api.get(path).json()
                    self.assertNotIn("fixture-only", json.dumps(info))
                    self.assertEqual(len(info["muse_models"]), 3)
                    payload = dict(
                        name="Muse",
                        id="",
                        model="muse-wonder-1.0",
                        source="muse_api",
                        input_rate=1,
                        output_rate=2,
                        budget=1,
                    )
                    self.assertEqual(
                        api.put(
                            path, json=dict(payload, model="unsupported")
                        ).status_code,
                        422,
                    )
                    self.assertEqual(api.put(path, json=payload).status_code, 200)
                    self.assertEqual(models_ui.generate(db, "a", self.msg), "Ответ")
                    state = api.get(path).json()
                    self.assertEqual(state["last"]["model"], "muse-wonder-1.0")
                    self.assertAlmostEqual(float(state["totals"]["spent"]), 0.000026)
            finally:
                db.dispose()
                pg.cleanup()

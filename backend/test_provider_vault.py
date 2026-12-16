"""Tests for Web UI Provider Vault (AES-256-GCM, custom OpenAI/Anthropic, Prompt Caching, AI_PROVIDER=ui)."""

import os
import tempfile
import unittest
from unittest.mock import patch

import httpx
import pgserver
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

import models_ui
import provider
import provider_vault


class ProviderVaultTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.pg = pgserver.get_server(cls.tmp.name + "/pg")
        cls.db = create_engine(
            cls.pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        with cls.db.begin() as c:
            c.execute(
                text(
                    "CREATE TABLE IF NOT EXISTS chats(id text primary key, title text not null, updated timestamptz default now())"
                )
            )
            models_ui.init(c)

    @classmethod
    def tearDownClass(cls):
        cls.db.dispose()
        cls.pg.cleanup()
        cls.tmp.cleanup()

    def setUp(self):
        with self.db.begin() as c:
            c.execute(text("DELETE FROM model_usage"))
            c.execute(text("DELETE FROM model_profiles"))
            c.execute(text("DELETE FROM model_settings"))
            c.execute(text("DELETE FROM provider_connections"))
            c.execute(text("DELETE FROM chats"))
            c.execute(text("INSERT INTO chats(id,title) VALUES('c1','Test Chat')"))

    def test_encryption_aad_and_mask(self):
        with patch.dict(os.environ, SECRET_KEY="a" * 64):
            secret = "sk-fake-fixture-04-not-a-real-key"
            blob = provider_vault.encrypt_key("conn1", secret)
            self.assertNotIn(secret.encode(), blob)
            self.assertEqual(provider_vault.decrypt_key("conn1", blob), secret)
            with self.assertRaises(provider.ProviderError):
                provider_vault.decrypt_key("conn2", blob)
            self.assertEqual(provider_vault.mask_key(secret), "sk-f…-key")
            self.assertEqual(provider_vault.mask_key("short"), "••••")

    def test_normalize_url(self):
        self.assertEqual(
            provider_vault.normalize_url(
                "openai_compat", "https://openrouter.ai/api/v1/chat/completions"
            ),
            "https://openrouter.ai/api/v1",
        )
        self.assertEqual(
            provider_vault.normalize_url(
                "anthropic_compat", "https://proxy.example/v1/messages"
            ),
            "https://proxy.example/v1",
        )
        self.assertEqual(provider_vault.normalize_url("openai", ""), "")
        with self.assertRaises(ValueError):
            provider_vault.normalize_url("openai_compat", "")
        with self.assertRaises(ValueError):
            provider_vault.normalize_url("openai_compat", "ftp://bad.example/v1")

    def test_anthropic_prompt_caching_payload_and_headers(self):
        captured = {}

        def fake_post(url, **kw):
            captured["url"] = url
            captured["headers"] = kw["headers"]
            captured["json"] = kw["json"]
            return httpx.Response(
                200,
                json={
                    "content": [{"type": "text", "text": "Cached reply"}],
                    "usage": {
                        "input_tokens": 50,
                        "cache_creation_input_tokens": 200,
                        "cache_read_input_tokens": 1200,
                        "output_tokens": 30,
                    },
                },
            )

        conn = {
            "kind": "anthropic_compat",
            "base_url": "https://claude-proxy.example/v1",
            "model": "claude-sonnet-4-6",
            "api_key": "sk-ant-test-key",
            "prompt_cache": True,
        }
        msgs = [
            {"role": "system", "content": "Long system instructions."},
            {"role": "user", "content": "First question"},
            {"role": "assistant", "content": "First answer"},
            {"role": "user", "content": "Follow-up"},
        ]
        with patch.object(provider.httpx, "post", side_effect=fake_post):
            reply = provider.generate_connection(conn, msgs)

        self.assertEqual(str(reply), "Cached reply")
        self.assertEqual(captured["url"], "https://claude-proxy.example/v1/messages")
        self.assertEqual(captured["headers"]["x-api-key"], "sk-ant-test-key")
        self.assertEqual(
            captured["headers"]["anthropic-beta"], "prompt-caching-2024-07-31"
        )
        # System block carries ephemeral cache_control
        self.assertEqual(
            captured["json"]["system"],
            [
                {
                    "type": "text",
                    "text": "Long system instructions.",
                    "cache_control": {"type": "ephemeral"},
                }
            ],
        )
        # Second-to-last non-system turn (assistant prefix) also carries cache_control
        self.assertEqual(
            captured["json"]["messages"][1]["content"],
            [
                {
                    "type": "text",
                    "text": "First answer",
                    "cache_control": {"type": "ephemeral"},
                }
            ],
        )
        self.assertEqual(reply.tokens, (1450, 30))
        self.assertEqual(reply.cache_tokens, (200, 1200))

    def test_api_crud_test_and_live_switch_zero_env_keys(self):
        app = FastAPI()
        provider_vault.install(app, self.db, lambda: True)
        models_ui.install(app, self.db, lambda: True)
        client = TestClient(app)

        env = {
            "SECRET_KEY": "c" * 64,
            "AI_PROVIDER": "ui",
            "AI_API_KEY": "",
            "AI_MODEL": "",
            "AI_BASE_URL": "",
        }
        with patch.dict(os.environ, env):
            self.assertEqual(provider.defaults(), ("ui", "not configured"))
            self.assertFalse(provider.env_default_ready())

            # 1. Create Anthropic-compatible with Prompt Cache -> auto becomes default
            r1 = client.post(
                "/api/providers",
                json={
                    "name": "Claude Proxy",
                    "kind": "anthropic_compat",
                    "base_url": "https://ant.example/v1/messages",
                    "model": "claude-sonnet-4-6",
                    "api_key": "sk-fake-fixture-05-not-a-real-key",
                    "prompt_cache": True,
                    "is_default": False,
                },
            )
            self.assertEqual(r1.status_code, 200, r1.text)
            c1 = r1.json()
            self.assertTrue(c1["is_default"])
            self.assertTrue(c1["prompt_cache"])
            self.assertEqual(c1["base_url"], "https://ant.example/v1")
            self.assertEqual(c1["key_hint"], "sk-f…-key")
            self.assertNotIn("sk-fake-fixture-05-not-a-real-key", r1.text)

            # 2. Update without passing api_key keeps existing encrypted key
            r1_upd = client.put(
                f"/api/providers/{c1['id']}",
                json={
                    "name": "Claude Proxy Pro",
                    "kind": "anthropic_compat",
                    "base_url": "https://ant.example/v1",
                    "model": "claude-opus-4-6",
                    "api_key": "",
                    "prompt_cache": True,
                    "is_default": True,
                },
            )
            self.assertEqual(r1_upd.status_code, 200)
            self.assertEqual(r1_upd.json()["model"], "claude-opus-4-6")

            # 3. Create OpenAI-compatible (e.g. OpenRouter)
            r2 = client.post(
                "/api/providers",
                json={
                    "name": "OpenRouter",
                    "kind": "openai_compat",
                    "base_url": "https://openrouter.ai/api/v1",
                    "model": "deepseek/deepseek-chat",
                    "api_key": "sk-fake-fixture-06-not-a-real-key",
                    "prompt_cache": False,
                    "is_default": False,
                },
            )
            self.assertEqual(r2.status_code, 200)
            c2 = r2.json()
            self.assertFalse(c2["is_default"])

            # 4. models_ui.generate routes through default (Claude Proxy Pro) and records cache tokens
            seen = []

            def fake_post(url, **kw):
                seen.append((url, kw["headers"], kw["json"]["model"]))
                if "messages" in url:
                    return httpx.Response(
                        200,
                        json={
                            "content": [{"type": "text", "text": "From Claude"}],
                            "usage": {
                                "input_tokens": 10,
                                "cache_creation_input_tokens": 100,
                                "cache_read_input_tokens": 500,
                                "output_tokens": 20,
                            },
                        },
                    )
                return httpx.Response(
                    200,
                    json={
                        "choices": [{"message": {"content": "From OpenRouter"}}],
                        "usage": {"prompt_tokens": 12, "completion_tokens": 8},
                    },
                )

            with patch.object(provider.httpx, "post", side_effect=fake_post):
                out1 = models_ui.generate(
                    self.db, "c1", [{"role": "user", "content": "Hi"}]
                )
                self.assertEqual(out1, "From Claude")
                self.assertEqual(seen[-1][0], "https://ant.example/v1/messages")
                self.assertEqual(seen[-1][2], "claude-opus-4-6")

                # Test endpoint works and returns cache_tokens
                t_res = client.post(f"/api/providers/{c1['id']}/test")
                self.assertEqual(t_res.status_code, 200)
                self.assertTrue(t_res.json()["ok"])
                self.assertEqual(t_res.json()["cache_tokens"], [100, 500])

                # 5. Instant live switch to OpenRouter (no restart!)
                sw = client.post(f"/api/providers/{c2['id']}/default")
                self.assertEqual(sw.status_code, 200)
                out2 = models_ui.generate(
                    self.db, "c1", [{"role": "user", "content": "Hi again"}]
                )
                self.assertEqual(out2, "From OpenRouter")
                self.assertEqual(
                    seen[-1][0], "https://openrouter.ai/api/v1/chat/completions"
                )
                self.assertEqual(seen[-1][2], "deepseek/deepseek-chat")

            # Verify ledger stored cache tokens
            m_info = client.get("/api/models/c1").json()
            self.assertEqual(m_info["totals"]["cache_created"], 100)
            self.assertEqual(m_info["totals"]["cache_read"], 500)
            self.assertIn("vault:" + c1["id"], m_info["sources"])
            self.assertIn("vault:" + c2["id"], m_info["sources"])

            # Delete non-default connection
            d_res = client.delete(f"/api/providers/{c1['id']}")
            self.assertEqual(d_res.status_code, 200)

    def test_rc5_models_discovery_responses_api_and_retries(self):
        app = FastAPI()
        provider_vault.install(app, self.db, lambda: True)
        models_ui.install(app, self.db, lambda: True)
        with (
            patch.dict(os.environ, SECRET_KEY="a" * 64, AI_PROVIDER="ui"),
            TestClient(app) as client,
        ):
            r1 = client.post(
                "/api/providers",
                json={
                    "name": "OpenAI Responses",
                    "kind": "openai",
                    "api_format": "responses",
                    "model": "gpt-4.1",
                    "api_key": "sk-resp-test-1234",
                },
            )
            self.assertEqual(r1.status_code, 200)
            pid = r1.json()["id"]
            self.assertEqual(r1.json()["protocol"], "openai_responses")

            ollama = client.post(
                "/api/providers",
                json={
                    "name": "Local Ollama",
                    "kind": "openai",
                    "template_id": "ollama",
                    "base_url": "http://localhost:11434/v1",
                    "model": "llama3.3",
                    "api_key": "",
                },
            )
            self.assertEqual(ollama.status_code, 200)
            self.assertEqual(ollama.json()["key_hint"], "no key")

            man = client.post(
                f"/api/providers/{pid}/models",
                json={"id": "my-custom-finetune", "name": "My Finetune", "context_window": 64000},
            )
            self.assertEqual(man.status_code, 200)
            man_id = man.json()["id"]

            with patch.object(
                provider.httpx,
                "get",
                return_value=httpx.Response(
                    200,
                    json={
                        "data": [
                            {"id": "gpt-4.1", "owned_by": "openai"},
                            {"id": "o3-mini", "owned_by": "openai"},
                            {"id": "text-embedding-3-large", "owned_by": "openai"},
                        ]
                    },
                ),
            ):
                ref = client.post(f"/api/providers/{pid}/models/refresh").json()
            self.assertTrue(ref["ok"])
            self.assertEqual(ref["count"], 3)
            by_mid = {m["model_id"]: m for m in ref["items"]}
            self.assertIn("my-custom-finetune", by_mid)
            self.assertTrue(by_mid["o3-mini"]["supports_reasoning"])
            self.assertFalse(by_mid["text-embedding-3-large"]["is_chat"])

            with patch.object(
                provider.httpx,
                "get",
                return_value=httpx.Response(
                    200, json={"data": [{"id": "gpt-4.1", "owned_by": "openai"}]}
                ),
            ):
                ref2 = client.post(f"/api/providers/{pid}/models/refresh").json()
            by_mid2 = {m["model_id"]: m for m in ref2["items"]}
            self.assertTrue(by_mid2["o3-mini"]["hidden"])
            self.assertFalse(by_mid2["my-custom-finetune"]["hidden"])

            with patch.object(
                provider.httpx, "get", return_value=httpx.Response(404, json={})
            ):
                ref_err = client.post(f"/api/providers/{pid}/models/refresh").json()
            self.assertFalse(ref_err["ok"])
            self.assertIn("specify the ID manually", ref_err["error"])
            self.assertGreaterEqual(len(ref_err["items"]), 3)

            self.assertEqual(
                client.patch(f"/api/models/{man_id}", json={"name": "Renamed"}).json()["name"],
                "Renamed",
            )
            self.assertEqual(
                client.delete(f"/api/models/{by_mid2['gpt-4.1']['id']}").status_code, 409
            )
            self.assertEqual(client.delete(f"/api/models/{man_id}").status_code, 200)

            calls = []

            def fake_post(url, **kw):
                calls.append((url, kw["json"]))
                if len(calls) == 1:
                    return httpx.Response(429, headers={"Retry-After": "1"}, json={})
                return httpx.Response(
                    200,
                    json={
                        "output": [{"content": [{"type": "output_text", "text": "Responses OK"}]}],
                        "usage": {"input_tokens": 15, "output_tokens": 7},
                    },
                )

            with self.db.connect() as c:
                conn = provider_vault.get_decrypted(c, pid)
            with (
                patch.object(provider, "_SLEEP", lambda _s: None),
                patch.object(provider.httpx, "post", side_effect=fake_post),
            ):
                out = provider.generate_connection(
                    conn,
                    [{"role": "system", "content": "Be brief"}, {"role": "user", "content": "Hi"}],
                )
            self.assertEqual(str(out), "Responses OK")
            self.assertEqual(out.tokens, (15, 7))
            self.assertTrue(calls[0][0].endswith("/responses"))
            self.assertEqual(calls[0][1]["instructions"], "Be brief")
            self.assertEqual(len(calls), 2)

            ant_pages = [
                httpx.Response(
                    200,
                    json={
                        "data": [{"id": "claude-sonnet-4-6", "display_name": "Claude Sonnet 4.6"}],
                        "has_more": True,
                        "last_id": "claude-sonnet-4-6",
                    },
                ),
                httpx.Response(
                    200,
                    json={
                        "data": [{"id": "claude-opus-4-6", "display_name": "Claude Opus 4.6"}],
                        "has_more": False,
                    },
                ),
            ]
            with patch.object(provider.httpx, "get", side_effect=ant_pages):
                ant_models = provider.list_models(
                    {"kind": "anthropic", "api_key": "sk-ant-x", "base_url": "", "append_v1": True}
                )
            self.assertEqual([m["id"] for m in ant_models], ["claude-sonnet-4-6", "claude-opus-4-6"])

            with patch.object(
                provider.httpx,
                "get",
                return_value=httpx.Response(
                    200,
                    json={
                        "models": [
                            {
                                "name": "models/gemini-2.5-pro",
                                "displayName": "Gemini 2.5 Pro",
                                "supportedGenerationMethods": ["generateContent"],
                            },
                            {
                                "name": "models/embedding-001",
                                "supportedGenerationMethods": ["embedContent"],
                            },
                        ]
                    },
                ),
            ):
                gem_models = provider.list_models(
                    {"kind": "gemini", "api_key": "AIza-test", "base_url": "", "append_v1": True}
                )
            self.assertEqual([m["id"] for m in gem_models], ["gemini-2.5-pro"])


if __name__ == "__main__":
    unittest.main()

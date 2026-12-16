"""Tests for OAuth 2.0 (PKCE, Device Code for Kimi/Copilot, Manual Bearer, single-flight refresh)."""

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import httpx
import pgserver
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

import oauth
import provider_vault


class OAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.pg = pgserver.get_server(cls.tmp.name + "/pg")
        cls.db = create_engine(
            cls.pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        with cls.db.begin() as c:
            provider_vault.init(c)
            oauth.init(c)

    @classmethod
    def tearDownClass(cls):
        cls.db.dispose()
        cls.pg.cleanup()
        cls.tmp.cleanup()

    def setUp(self):
        self.env = patch.dict(
            os.environ,
            SECRET_KEY="b" * 64,
            DOMAIN="example.com",
            AI_PROVIDER="ui",
        )
        self.env.start()
        self.addCleanup(self.env.stop)
        with self.db.begin() as c:
            c.execute(text("DELETE FROM oauth_pending"))
            c.execute(text("DELETE FROM provider_connections"))

    def _app(self):
        app = FastAPI()
        provider_vault.install(app, self.db, lambda: True)
        oauth.install(app, self.db, lambda: True)
        return TestClient(app)

    def test_pkce_start_and_callback_encrypts_tokens(self):
        client = self._app()
        started = client.get("/api/oauth/anthropic/start?label=MyClaude").json()
        self.assertIn("claude.ai/oauth/authorize", started["url"])
        self.assertIn("code_challenge=", started["url"])
        state = started["state"]

        def fake_post(url, **kw):
            self.assertEqual(url, "https://console.anthropic.com/v1/oauth/token")
            self.assertEqual(kw["json"]["code"], "auth-code-123")
            self.assertTrue(len(kw["json"]["code_verifier"]) > 20)
            return httpx.Response(
                200,
                json={
                    "access_token": "sk-fake-fixture-01-not-a-real-key",
                    "refresh_token": "sk-fake-fixture-02-not-a-real-key",
                    "expires_in": 3600,
                },
            )

        with patch.object(oauth.httpx, "post", side_effect=fake_post):
            cb = client.get(f"/oauth/callback?state={state}&code=auth-code-123")
        self.assertEqual(cb.status_code, 200)
        self.assertIn("MyClaude", cb.text)

        items = client.get("/api/providers").json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["auth_type"], "oauth")
        self.assertNotIn("sk-fake-fixture-01-not-a-real-key", str(items[0]))
        self.assertTrue(items[0]["key_hint"].startswith("sk-f"))

        # Verify refresh when token is within 5 min of expiry
        pid = items[0]["id"]
        with self.db.begin() as c:
            c.execute(
                text("UPDATE provider_connections SET oauth_expires_at=:e WHERE id=:id"),
                {"e": datetime.now(timezone.utc) + timedelta(minutes=2), "id": pid},
            )
            conn = provider_vault.get_decrypted(c, pid)

        def fake_refresh(url, **kw):
            self.assertEqual(kw["json"]["grant_type"], "refresh_token")
            self.assertEqual(kw["json"]["refresh_token"], "sk-fake-fixture-02-not-a-real-key")
            return httpx.Response(
                200,
                json={"access_token": "sk-fake-fixture-03-not-a-real-key", "expires_in": 7200},
            )

        with patch.object(oauth.httpx, "post", side_effect=fake_refresh):
            updated = oauth.refresh(self.db, conn)
        self.assertEqual(updated["api_key"], "sk-fake-fixture-03-not-a-real-key")

    def test_device_flow_kimi_and_copilot(self):
        client = self._app()
        for kind in ("kimi", "copilot"):
            with patch.object(
                oauth.httpx,
                "post",
                return_value=httpx.Response(
                    200,
                    json={
                        "device_code": f"dev-{kind}",
                        "user_code": "ABCD-1234",
                        "verification_uri": f"https://example.com/{kind}",
                        "interval": 5,
                        "expires_in": 600,
                    },
                ),
            ):
                res = client.post(f"/api/oauth/{kind}/device", json={"label": f"My {kind}"}).json()
            self.assertEqual(res["user_code"], "ABCD-1234")

            with patch.object(
                oauth.httpx,
                "post",
                return_value=httpx.Response(200, json={"error": "authorization_pending"}),
            ):
                p1 = client.post(
                    f"/api/oauth/{kind}/device/poll", json={"state": res["state"]}
                ).json()
            self.assertEqual(p1["status"], "pending")

            with patch.object(
                oauth.httpx,
                "post",
                return_value=httpx.Response(
                    200, json={"access_token": f"tok-{kind}-123456", "expires_in": 3600}
                ),
            ):
                p2 = client.post(
                    f"/api/oauth/{kind}/device/poll", json={"state": res["state"]}
                ).json()
            self.assertEqual(p2["status"], "connected")
            self.assertEqual(p2["connection"]["kind"], kind)

    def test_manual_oauth_bearer_token(self):
        client = self._app()
        res = client.post(
            "/api/oauth/openai/manual",
            json={
                "name": "Custom Bearer",
                "base_url": "https://relay.example/v1/chat/completions",
                "bearer_token": "eyJhbGciOiJIUzI1NiJ9.test.token",
                "model": "gpt-4o",
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["oauth_manual"])
        self.assertIsNone(body["oauth_expires_at"])
        self.assertEqual(body["base_url"], "https://relay.example/v1")


if __name__ == "__main__":
    unittest.main()

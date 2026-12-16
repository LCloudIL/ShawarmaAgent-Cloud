"""Tests for Cloud Providers and Local Servers template catalog."""

import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

import provider_templates


class ProviderTemplateTests(unittest.TestCase):
    def test_catalog_completeness_and_endpoints(self):
        app = FastAPI()
        provider_templates.install(app, None, lambda: True)
        client = TestClient(app)
        data = client.get("/api/provider-templates").json()

        cloud_ids = {t["id"] for t in data["cloud"]}
        local_ids = {t["id"] for t in data["local"]}
        for required in (
            "deepseek",
            "moonshot",
            "zhipu",
            "bailian",
            "minimax",
            "doubao",
            "stepfun",
            "groq",
            "mistral",
            "together",
            "fireworks",
            "cerebras",
            "nvidia",
            "huggingface",
            "elevenlabs",
        ):
            self.assertIn(required, cloud_ids)
        self.assertEqual(local_ids, {"ollama", "lmstudio"})

        zhipu = provider_templates.get_template("zhipu")
        self.assertTrue(any(e["append_v1"] is False and "paas/v4" in e["base_url"] for e in zhipu["endpoints"]))
        ollama = provider_templates.get_template("ollama")
        self.assertTrue(ollama["allow_empty_key"])
        self.assertTrue(ollama["allow_http"])
        self.assertEqual(ollama["endpoints"][0]["base_url"], "http://localhost:11434/v1")


if __name__ == "__main__":
    unittest.main()

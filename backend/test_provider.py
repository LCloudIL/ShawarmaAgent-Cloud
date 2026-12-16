"""Offline checks: python3 -B backend/test_provider.py"""

import copy
import os
import unittest
from unittest.mock import patch

import httpx

if __package__:
    from . import provider
else:
    import provider


class ProviderTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"AI_API_KEY": "mock-secret", "AI_MODEL": "demo"}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        mock = patch.object(provider.httpx, "post", autospec=True)
        self.post = mock.start()
        self.addCleanup(mock.stop)
        self.messages = [{"role": "system", "content": "Be brief."},
                         {"role": "user", "content": "Hello"},
                         {"role": "assistant", "content": "Hi"},
                         {"role": "user", "content": "More?"}]

    def check(self, name, response, url, headers):
        os.environ["AI_PROVIDER"] = name
        self.post.return_value = httpx.Response(200, json=response)
        original = copy.deepcopy(self.messages)
        self.assertEqual(provider.generate(self.messages), "Hello!")
        self.assertEqual(self.messages, original)
        self.post.assert_called_once()
        args, kwargs = self.post.call_args
        self.assertEqual(args, (url,))
        self.assertEqual(kwargs["headers"], headers)
        self.assertFalse(kwargs["follow_redirects"])
        for seconds in kwargs["timeout"].as_dict().values():
            self.assertTrue(0 < seconds <= 60)
        return kwargs["json"]

    def test_openai(self):
        body = self.check("openai", {"choices": [{"message": {"content": "Hello!"}}]},
                          "https://api.openai.com/v1/chat/completions",
                          {"Authorization": "Bearer mock-secret"})
        self.assertEqual(body, {"messages": self.messages, "model": "demo", "max_tokens": 2048})

    def test_compatible_version_and_model(self):
        os.environ.update(AI_BASE_URL="https://example.invalid/proxy/v2/", AI_MODEL="gpt-5-mini")
        body = self.check("openai", {"choices": [{"message": {"content": "Hello!"}}]},
                          "https://example.invalid/proxy/v2/chat/completions",
                          {"Authorization": "Bearer mock-secret"})
        self.assertEqual(body["max_completion_tokens"], 2048)
        self.assertNotIn("max_tokens", body)

    def test_anthropic(self):
        body = self.check("anthropic", {"content": [{"type": "thinking", "thinking": "skip"},
                          {"type": "text", "text": "Hello"}, {"type": "text", "text": "!"}]},
                          "https://api.anthropic.com/v1/messages",
                          {"x-api-key": "mock-secret", "anthropic-version": "2023-06-01"})
        self.assertEqual(body, {"model": "demo", "max_tokens": 2048,
                                "system": "Be brief.", "messages": self.messages[1:]})

    def test_gemini(self):
        os.environ["AI_MODEL"] = "models/demo"
        parts = [{"thought": True, "text": "skip"}, {"text": "Hello"}, {"text": "!"}]
        body = self.check("gemini", {"candidates": [{"content": {"parts": parts}}]},
                          "https://generativelanguage.googleapis.com/v1beta/models/demo:generateContent",
                          {"x-goog-api-key": "mock-secret"})
        self.assertEqual(body["systemInstruction"], {"parts": [{"text": "Be brief."}]})
        self.assertEqual(body["generationConfig"], {"maxOutputTokens": 2048})
        self.assertEqual(body["contents"], [{"role": role, "parts": [{"text": text}]}
                         for role, text in [("user", "Hello"), ("model", "Hi"), ("user", "More?")]])

    def test_metadata_aliases_and_explicit_reasoning(self):
        meta = provider.infer_model_meta("vendor/custom-chat", {})
        self.assertIsNone(meta["context_window"])
        self.assertIsNone(meta["max_output"])
        self.assertIsNone(meta["supports_reasoning"])

    def test_fable_versions_have_expected_context_and_reasoning(self):
        for model in ("claude-fable-5.2", "claude-fable-5-2"):
            with self.subTest(model=model):
                meta = provider.infer_model_meta(model, {})
                self.assertEqual(meta["context_window"], 200_000)
                self.assertEqual(meta["max_output"], 16_384)
                self.assertTrue(meta["supports_reasoning"])

    def test_metadata_aliases_and_explicit_reasoning(self):
        meta = provider.infer_model_meta("vendor/custom", {
            "contextWindow": "65536", "maxCompletionTokens": 4096,
            "supports_reasoning": True,
        })
        self.assertEqual(meta["context_window"], 65536)
        self.assertEqual(meta["max_output"], 4096)
        self.assertTrue(meta["supports_reasoning"])

        for suffix, expected in [("", "/v1beta"), ("/v1beta/", "/v1beta"), ("/v1", "/v1")]:
            os.environ["AI_BASE_URL"] = "https://example.invalid" + suffix
            self.assertEqual(provider._root("", "v1beta"), "https://example.invalid" + expected)

    def test_errors_are_sanitized(self):
        for failure in [httpx.Response(403, text="mock-secret"), httpx.Response(200, text="mock-secret"),
                        httpx.Response(200, json={"choices": []}), httpx.ReadTimeout("mock-secret"),
                        httpx.ConnectError("mock-secret")]:
            with self.subTest(failure=type(failure)):
                self.post.side_effect = [failure]
                with self.assertRaises(provider.ProviderError) as error:
                    provider.generate(self.messages)
                self.assertNotIn("mock-secret", str(error.exception))

    def test_invalid_input_never_sent(self):
        with self.assertRaises(ValueError):
            provider.generate([{"role": "user", "content": None}])
        for settings in [{"AI_PROVIDER": "bad"}, {"AI_API_KEY": ""},
                         {"AI_BASE_URL": "https://example.invalid/?key=mock-secret"}]:
            with patch.dict(os.environ, settings), self.assertRaises(provider.ProviderError):
                provider.generate(self.messages)
        self.post.assert_not_called()


if __name__ == "__main__":
    unittest.main()

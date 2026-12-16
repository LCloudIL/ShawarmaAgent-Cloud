"""Regression tests for 2.0 RC2 AI chat reliability fixes:
- PATCH /api/providers/{pid}/model preserves base_url & settings (never clobbers custom endpoints)
- openrouter/xai/kimi default URLs never fall back to api.openai.com
- AI_STREAM=1 gracefully falls back when stream_options is rejected (400/422) or upstream returns JSON/incomplete SSE
- ProviderError surfaces cleanly instead of generic 'Не удалось получить ответ'
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest

BACKEND = Path(__file__).resolve().parent
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import provider


class _FakeStreamResp:
    def __init__(self, status_code=200, lines=None, headers=None, json_body=None):
        self.status_code = status_code
        self._lines = lines or []
        self.headers = headers or {"content-type": "text/event-stream"}
        self._json_body = json_body

    @property
    def is_success(self):
        return 200 <= self.status_code < 300

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        if self._json_body is not None:
            return json.dumps(self._json_body).encode("utf-8")
        return b""

    def json(self):
        return self._json_body or {}

    def iter_lines(self):
        for ln in self._lines:
            yield ln


class _FakePostResp:
    def __init__(self, status_code=200, body=None, headers=None):
        self.status_code = status_code
        self._body = body or {}
        self.headers = headers or {"content-type": "application/json"}

    @property
    def is_success(self):
        return 200 <= self.status_code < 300

    def json(self):
        return self._body


def test_openrouter_xai_kimi_never_hit_openai_when_base_url_empty(monkeypatch):
    seen_urls = []

    def fake_post(url, **kwargs):
        seen_urls.append(url)
        return _FakePostResp(
            200,
            {"choices": [{"message": {"content": "pong"}, "finish_reason": "stop"}]},
        )

    monkeypatch.setattr(httpx, "post", fake_post)
    monkeypatch.setenv("AI_STREAM", "0")

    for kind, expected_host in (
        ("openrouter", "openrouter.ai/api/v1/chat/completions"),
        ("xai", "api.x.ai/v1/chat/completions"),
        ("kimi", "api.kimi.com/coding/v1/chat/completions"),
    ):
        conn = {
            "id": "a" * 32,
            "kind": kind,
            "base_url": "",
            "append_v1": True,
            "api_format": "chat",
            "model": "test-model",
            "api_key": "sk-test-12345",
        }
        out = provider.generate_connection(
            conn, [{"role": "user", "content": "hi"}], retries=False
        )
        assert str(out) == "pong"
        assert expected_host in seen_urls[-1], seen_urls[-1]


def test_stream_options_400_falls_back_to_clean_stream_and_handles_missing_done(monkeypatch):
    monkeypatch.setenv("AI_STREAM", "1")
    stream_calls = []

    def fake_stream(method, url, headers=None, json=None, **kwargs):
        stream_calls.append(dict(json or {}))
        if "stream_options" in (json or {}):
            return _FakeStreamResp(
                400,
                headers={"content-type": "application/json"},
                json_body={"error": {"message": "Unknown field stream_options"}},
            )
        # Valid SSE chunks, blank data: line, and EOF without [DONE]
        return _FakeStreamResp(
            200,
            lines=[
                "data: ",
                'data: {"choices":[{"delta":{"content":"Привет, "}}]}',
                'data: {"choices":[{"delta":{"content":"бро!"},"finish_reason":"stop"}]}',
            ],
        )

    monkeypatch.setattr(httpx, "stream", fake_stream)
    chunks = []
    conn = {
        "id": "b" * 32,
        "kind": "openai",
        "base_url": "https://relay.example.com/v1",
        "append_v1": True,
        "api_format": "chat",
        "model": "custom-model",
        "api_key": "sk-test-12345",
    }
    reply = provider.generate_connection(
        conn,
        [{"role": "user", "content": "say hi"}],
        progress=chunks.append,
        retries=False,
    )
    assert str(reply) == "Привет, бро!"
    assert len(stream_calls) == 2
    assert "stream_options" in stream_calls[0]
    assert "stream_options" not in stream_calls[1]


def test_stream_failure_falls_back_to_non_stream_post(monkeypatch):
    monkeypatch.setenv("AI_STREAM", "1")

    def fake_stream(*args, **kwargs):
        raise httpx.ReadError("broken chunked stream")

    def fake_post(url, **kwargs):
        return _FakePostResp(
            200,
            {"choices": [{"message": {"content": "Non-stream fallback OK"}}]},
        )

    monkeypatch.setattr(httpx, "stream", fake_stream)
    monkeypatch.setattr(httpx, "post", fake_post)

    conn = {
        "id": "c" * 32,
        "kind": "openai",
        "base_url": "https://relay.example.com/v1",
        "append_v1": True,
        "api_format": "chat",
        "model": "gpt-4o-mini",
        "api_key": "sk-test-12345",
    }
    reply = provider.generate_connection(
        conn,
        [{"role": "user", "content": "hi"}],
        progress=lambda _p: None,
        retries=False,
    )
    assert str(reply) == "Non-stream fallback OK"


def test_openai_list_content_blocks_supported():
    data = {
        "choices": [
            {
                "message": {
                    "content": [
                        {"type": "text", "text": "Part 1 "},
                        {"type": "text", "text": "Part 2"},
                    ]
                }
            }
        ]
    }
    assert provider._text("openai_chat", data) == "Part 1 Part 2"


def test_max_completion_tokens_for_prefixed_gpt5_and_o3():
    _, body1 = provider._request(
        "openai_chat", "openai/gpt-5-mini", [{"role": "user", "content": "hi"}]
    )
    assert "max_completion_tokens" in body1 and "max_tokens" not in body1
    _, body2 = provider._request(
        "openai_chat", "openai/o3-mini", [{"role": "user", "content": "hi"}]
    )
    assert "max_completion_tokens" in body2 and "max_tokens" not in body2

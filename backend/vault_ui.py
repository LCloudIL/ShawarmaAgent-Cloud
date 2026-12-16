"""E2E harness for Web UI Provider Vault: starts with AI_PROVIDER=ui and ZERO keys in .env."""

import os
from contextlib import contextmanager
from threading import Thread
from unittest.mock import patch

import httpx
from celery.beat import Service
from celery.contrib.testing.worker import start_worker


@contextmanager
def vault_ui(m, tmp, redis):
    calls = []

    def fake_post(url, **kw):
        calls.append((url, kw["headers"], kw["json"]))
        if url == "https://ant-proxy.example/v1/messages":
            assert kw["headers"]["x-api-key"] == "sk-ant-ui-test-key-0001"
            assert kw["headers"]["anthropic-beta"] == "prompt-caching-2024-07-31"
            if kw["json"].get("system"):
                assert isinstance(kw["json"]["system"], list)
                assert kw["json"]["system"][0]["cache_control"] == {"type": "ephemeral"}
            return httpx.Response(
                200,
                json={
                    "content": [{"type": "text", "text": "Ответ от Anthropic с кешем"}],
                    "usage": {
                        "input_tokens": 40,
                        "cache_creation_input_tokens": 120,
                        "cache_read_input_tokens": 840,
                        "output_tokens": 25,
                    },
                },
            )
        if url == "https://openrouter.example/api/v1/chat/completions":
            assert kw["headers"]["Authorization"] == "Bearer sk-or-ui-test-key-0002"
            assert kw["json"]["model"] == "deepseek/deepseek-chat"
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": "Ответ от кастомного OpenAI API"}}
                    ],
                    "usage": {"prompt_tokens": 22, "completion_tokens": 11},
                },
            )
        raise AssertionError(f"Unexpected upstream URL: {url}")

    def fake_get(url, **kw):
        if "/models" in url:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "claude-sonnet-4-6", "display_name": "Claude Sonnet 4.6"},
                        {"id": "claude-opus-4-6", "display_name": "Claude Opus 4.6"},
                    ],
                    "has_more": False,
                },
            )
        raise AssertionError(f"Unexpected GET URL: {url}")

    m.celery.conf.broker_url = "redis+socket://" + redis.socket_file
    with (
        patch.dict(
            os.environ,
            AI_PROVIDER="ui",
            AI_API_KEY="",
            AI_MODEL="",
            AI_BASE_URL="",
        ),
        patch.object(m.provider.httpx, "post", side_effect=fake_post),
        patch.object(m.provider.httpx, "get", side_effect=fake_get),
        patch.object(m.notify, "deliver"),
        start_worker(
            m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
        ),
    ):
        beat = Service(
            app=m.celery, schedule_filename=tmp + "/vault-beat", max_interval=0.3
        )
        thread = Thread(target=beat.start, daemon=True)
        thread.start()
        try:
            yield
            # Expect: 1 test call + 1 Anthropic chat call + 1 OpenAI-compat chat call
            assert len(calls) == 3, f"expected 3 calls, got {len(calls)}"
        finally:
            beat.stop()
            thread.join(7)
    m.celery.close()

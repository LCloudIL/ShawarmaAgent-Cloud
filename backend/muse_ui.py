"""Browser test exercises Meta profile selection with offline synchronous HTTP stub."""

import os, httpx
from contextlib import contextmanager
from threading import Thread
from unittest.mock import patch
from celery.contrib.testing.worker import start_worker
from celery.beat import Service


@contextmanager
def muse_ui(m, tmp, redis):
    def fake(url, **kw):
        assert url == "https://api.meta.ai/v1/chat/completions"
        assert kw["json"]["model"] == "muse-wonder-1.0"
        assert kw["json"]["messages"][-1]["content"] == "Контрольный вопрос"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": "Ответ тестового профиля Muse"},
                    }
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 4},
            },
        )

    m.celery.conf.broker_url = "redis+socket://" + redis.socket_file
    with patch.dict(os.environ, MUSE_API_KEY="example-transport-only"), patch.object(
        m.provider.httpx, "post", side_effect=fake
    ) as sent, patch.object(m.notify, "deliver"), start_worker(
        m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
    ):
        beat = Service(
            app=m.celery, schedule_filename=tmp + "/muse-beat", max_interval=0.3
        )
        thread = Thread(target=beat.start, daemon=True)
        thread.start()
        try:
            yield
            assert sent.call_count == 1
        finally:
            beat.stop()
            thread.join(7)
    m.celery.close()

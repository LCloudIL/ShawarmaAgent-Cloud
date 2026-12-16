"""Temporary PG + real Celery; only the model and outgoing notifications are stubbed."""

from celery.contrib.testing.worker import start_worker
from celery.beat import Service
from contextlib import contextmanager
from threading import Thread
from unittest.mock import patch
import json


@contextmanager
def mission_ui(m, tmp, redis):
    def generate(msgs):
        if "Return strictly JSON" in msgs[0]["content"]:
            return (
                '{"steps":["Compare the amounts in the report","Write a summary note"]}'
            )
        if "You are working with text" in msgs[0]["content"]:
            info = json.loads(msgs[-1]["content"])
            if not info["completed"]:
                return "The first amount is 400 UAH, the second is 425 UAH."
            assert info["completed"][0].startswith("The first amount")
            return (
                "# Summary note\n\nTwo payments: 400 and 425 UAH. Total **825 UAH**."
            )
        return "Check complete: 825 UAH."

    m.celery.conf.broker_url = "redis+socket://" + redis.socket_file
    with patch.object(m.provider, "generate", side_effect=generate) as ai, patch.object(
        m.notify, "deliver"
    ), start_worker(m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"):
        beat = Service(
            app=m.celery, schedule_filename=tmp + "/mission-beat", max_interval=0.3
        )
        t = Thread(target=beat.start, daemon=True)
        t.start()
        try:
            yield
            assert ai.call_count == 6, ai.call_count
        finally:
            beat.stop()
            t.join(6)
    m.celery.close()

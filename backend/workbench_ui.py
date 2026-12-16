"""Local end-to-end fixture: real queue and OCR; NO real runner. Fixed known output only."""

import base64, os
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from contextlib import contextmanager
from celery.contrib.testing.worker import start_worker
from celery.beat import Service
from test_ocr import page, encode


@contextmanager
def workbench(m, tmp, redis):
    Path(tmp, "scan.png").write_bytes(
        encode(page("Invoice 425\n\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e\n\u041f\u0440\u0438\u0432\u0435\u0442 \u041c\u043e\u0441\u043a\u0432\u0430"), "PNG")
    )
    Path(tmp, "report.pdf").write_bytes(
        encode(
            page("First page 425"),
            "PDF",
            save_all=True,
            append_images=[page("\u0412\u0456\u0442\u0430\u044e \u0423\u043a\u0440\u0430\u0457\u043d\u043e")],
        )
    )
    m.celery.conf.broker_url = "redis+socket://" + redis.socket_file

    def fixture_runner(data):
        assert (
            data["code"] == "wc -w < scan.txt > count.txt" and data["language"] == "sh"
        )
        assert list(data["inputs"]) == ["scan.txt"] and data["outputs"] == ["count.txt"]
        lines = base64.b64decode(data["inputs"]["scan.txt"]).decode()
        assert "425" in lines
        payload = (str(len(lines.split())) + "\n").encode()
        return {
            "exit": 0,
            "files": {"count.txt": base64.b64encode(payload).decode()},
            "output": "",
        }

    tick = m.inbox.tick

    def when_away(c, enqueue):
        if Path(tmp, "away").exists():
            tick(c, enqueue)

    def notify(db, jid, status):
        if Path(tmp, "away").exists():
            Path(tmp, "server-done").write_text(status)

    with patch.object(m.inbox, "tick", side_effect=when_away), patch.object(
        m.notify, "deliver", side_effect=notify
    ), patch.dict(os.environ, ENABLE_COMPUTE="1", FIXTURE_DIR=tmp), patch.object(
        m.lab, "_exchange", side_effect=fixture_runner
    ) as runner, patch.object(
        m.provider, "generate", side_effect=AssertionError("AI not allowed")
    ) as ai, start_worker(
        m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
    ):
        beat = Service(
            app=m.celery, schedule_filename=tmp + "/ui-scheduler", max_interval=0.3
        )
        thread = Thread(target=beat.start, daemon=True)
        thread.start()
        try:
            yield
            assert runner.call_count == 1 and ai.call_count == 0
        finally:
            beat.stop()
            thread.join(5)
    m.celery.close()

"""Offline mission fixture: real Beat, worker and Chromium, no external I/O or shell."""

import base64
import json
import os
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from threading import Thread
from unittest.mock import patch

from celery.beat import Service
from celery.contrib.testing.worker import start_worker

URL = "https://fixture.example/"
PROGRAM = "/^Price [0-9]+$/ {print 2 * $2}"
EXPECTED = "awk '" + PROGRAM + "' step1.txt"
STEPS = [
    "Open the page and read the price",
    "Calculate the cost of two items",
    "Write a report",
]


def generate(msgs):
    context = json.loads(msgs[-1]["content"])
    completed = context["completed"]
    if "current" not in context:
        assert not completed and not context["plan"]
        return json.dumps({"steps": STEPS}, ensure_ascii=False)
    assert context["current"] == STEPS[len(completed)]
    if not completed:
        return json.dumps(
            {
                "tool": "browser",
                "url": URL,
                "steps": [
                    {"action": "click", "selector": "button"},
                    {"action": "extract", "selector": "h1"},
                ],
            }
        )
    assert "Price 42" in completed[0]
    if len(completed) == 1:
        return json.dumps(
            {
                "tool": "linux",
                "language": "sh",
                "code": EXPECTED,
                "inputs": ["step1.txt"],
                "outputs": [],
            }
        )
    assert "84" in completed[1]
    return "# Report\n\nPrice per item: 42. For two items: **84**."


def fetch(url):
    assert url == URL
    content = b"""<h1>Market</h1>
    <button onclick="document.querySelector('h1').innerText='Price 42'">Update</button>"""
    return dict(mime="text/html", status=200, body=base64.b64encode(content).decode())


def exchange(data):
    assert data["language"] == "sh" and data["code"] == EXPECTED
    assert list(data["inputs"]) == ["step1.txt"] and data["outputs"] == []
    text = base64.b64decode(data["inputs"]["step1.txt"], validate=True).decode()
    assert "Price 42" in text
    # Fixed, prewritten arithmetic only. Never evaluate the proposed command string.
    if text.splitlines()[-1] != "Price 42":
        raise AssertionError("unexpected test price")
    with tempfile.TemporaryDirectory() as folder:
        Path(folder, "step1.txt").write_text(text, encoding="utf8")
        calc = subprocess.run(
            ["/usr/bin/awk", PROGRAM, "step1.txt"],
            cwd=folder,
            env={"LC_ALL": "C"},
            capture_output=True,
            text=True,
            check=True,
            timeout=3,
        )
    assert calc.stdout.strip() == "84"
    return {"exit": 0, "output": calc.stdout, "files": {}}


@contextmanager
def action_ui(m, tmp, redis):
    root = Path(tmp, "pilot")
    root.mkdir()
    m.celery.conf.broker_url = "redis+socket://" + redis.socket_file
    bridge = subprocess.Popen(
        ["node", "test-bridge.mjs", root],
        cwd=Path(__file__).resolve().parents[1] / "pilot",
        env={k: os.environ[k] for k in ("PATH", "HOME")},
    )
    try:
        with (
            patch.dict(
                os.environ,
                ENABLE_BROWSER="1",
                BROWSER_HOSTS="fixture.example",
                ENABLE_COMPUTE="1",
            ),
            patch.object(m.pilot, "ROOT", root),
            patch.object(m.pilot, "fetch", side_effect=fetch) as page,
            patch.object(m.provider, "generate", side_effect=generate) as ai,
            patch.object(m.lab, "_exchange", side_effect=exchange) as runner,
            patch.object(m.notify, "deliver"),
            start_worker(
                m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
            ),
        ):
            beat = Service(
                app=m.celery, schedule_filename=tmp + "/action-beat", max_interval=0.3
            )
            thread = Thread(target=beat.start, daemon=True)
            thread.start()
            try:
                yield
                assert bridge.wait(timeout=10) == 0
                page.assert_called_once_with(URL)
                runner.assert_called_once()
                assert ai.call_count == 4, ai.call_count
            finally:
                beat.stop()
                thread.join(6)
    finally:
        if bridge.poll() is None:
            bridge.kill()
            bridge.wait()
        m.celery.close()

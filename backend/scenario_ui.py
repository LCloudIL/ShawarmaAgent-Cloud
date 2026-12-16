"""Two isolated Chromium processes: the mobile-control UI and the page it operates."""

import os, threading, subprocess, base64, tempfile, time
from pathlib import Path
from contextlib import contextmanager
from unittest.mock import patch


@contextmanager
def fixture(m):
    def public_site(url):
        assert url == "https://fixture.example/"
        content = """<!DOCTYPE html><html lang="ru"><meta charset="UTF-8"><style>body{background:#faf5ee;font:22px Arial;color:#302118;margin:0}header{padding:40px 70px;border-bottom:1px solid #d2c0ae;font-weight:bold;letter-spacing:1px}section{padding:62px 70px}b{color:#8f481f}h1{font-size:62px;letter-spacing:-2px;margin:20px 0 52px}button{position:absolute;top:330px;left:70px;font:24px Arial;background:#9f4a1e;color:white;border:0;padding:20px 36px;border-radius:8px}article{margin:140px 0;font-size:32px}</style><header>MARKET / 01　 ·　 Тестовая страница</header><section><b>КОФЕ　/　ЗЕРНО</b><h1>Эфиопия, 250 г</h1><button onclick="document.querySelector('article').innerText='Цена: 425 грн'">Показать цену</button><article>Цена не выбрана</article></section></html>"""
        return dict(
            status=200,
            body=base64.b64encode(content.encode()).decode(),
            mime="text/html; charset=utf-8",
        )

    def model(messages):
        assert "sample-line" in messages[-1]["content"]
        return "# Итог\n\n| Позиция | Сумма |\n|---|---|\n| Кофе | 425 |\n| Проверка | =1+2 |"

    stop = threading.Event()
    errors = []

    def loop():
        try:
            while not stop.wait(0.15):
                with m.db.connect() as c:
                    ids = (
                        m.q(c, "select id from jobs where status='queued'")
                        .scalars()
                        .all()
                    )
                for i in ids:
                    m.execute(i)
        except Exception as exc:
            errors.append(type(exc).__name__)

    with tempfile.TemporaryDirectory() as root, patch.object(
        m.pilot, "ROOT", Path(root)
    ), patch.object(m.pilot, "fetch", public_site), patch.object(
        m.provider, "generate", model
    ), patch.dict(
        os.environ, ENABLE_BROWSER="1", BROWSER_HOSTS="fixture.example"
    ):
        proc = subprocess.Popen(
            ["node", "test-bridge.mjs", root],
            cwd=Path(__file__).resolve().parents[1] / "pilot",
            env={k: os.environ[k] for k in ("HOME", "PATH")},
        )
        t = threading.Thread(target=loop, daemon=True)
        t.start()
        try:
            yield
        finally:
            stop.set()
            t.join(8)
            if proc.poll() is None:
                proc.kill()
                proc.wait()
        assert not errors

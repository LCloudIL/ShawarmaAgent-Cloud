"""Local HTTPS browser smoke test, temporary database. Run after the UI build."""

import os, tempfile, secrets, subprocess, socket, threading, time
from pathlib import Path
from contextlib import nullcontext
from scenario_ui import fixture
from workbench_ui import workbench
from cloud_ui import mission_ui
from action_ui import action_ui
from muse_ui import muse_ui
from vault_ui import vault_ui
from rc6_ui import rc6_ui
import pyotp
import pgserver, uvicorn
from redislite import Redis
from fastapi.staticfiles import StaticFiles

front = Path(__file__).resolve().parents[1] / "frontend"
with tempfile.TemporaryDirectory() as tmp:
    pg = pgserver.get_server(tmp + "/pg")
    redis = Redis()
    try:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        domain = f"127.0.0.1:{port}"
        os.environ.update(
            APP_PASSWORD=secrets.token_hex(20),
            SECRET_KEY=secrets.token_hex(32),
            AI_MODEL="demo",
            DOMAIN=domain,
            DATABASE_URL=pg.get_uri().replace("postgresql://", "postgresql+psycopg://"),
            REDIS_URL="unix://" + redis.socket_file,
        )
        os.environ["TOTP_FILE"] = tmp + "/test_totp"
        factor = pyotp.TOTP(pyotp.random_base32())
        Path(os.environ["TOTP_FILE"]).write_text(factor.secret)
        os.environ["TEST_OTP"] = factor.now()
        import main as m

        if os.getenv("TEST_OCR_BIN"):
            m.ocr.TOOL_PATH = os.environ["TEST_OCR_BIN"] + ":/usr/bin:/bin"

        m.app.mount("/", StaticFiles(directory=front / "dist", html=True))
        subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                tmp + "/key",
                "-out",
                tmp + "/cert",
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
            ],
            check=True,
            stderr=subprocess.DEVNULL,
        )
        server = uvicorn.Server(
            uvicorn.Config(
                m.app,
                host="127.0.0.1",
                port=port,
                ssl_keyfile=tmp + "/key",
                ssl_certfile=tmp + "/cert",
                log_level="error",
            )
        )
        t = threading.Thread(target=server.run, daemon=True)
        t.start()
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.05)
        os.environ.setdefault("SCREEN_DIR", "")
        os.environ.setdefault("FIXTURE_DIR", "")
        try:
            context = {
                "muse": muse_ui,
                "actions": action_ui,
                "cloud": mission_ui,
                "vault": vault_ui,
                "rc6": rc6_ui,
                "workbench": workbench,
            }.get(os.getenv("UI_CASE"))
            with (
                context(m, tmp, redis)
                if context
                else fixture(m) if os.getenv("UI_CASE") == "scenario" else nullcontext()
            ):
                subprocess.run(
                    [
                        "node",
                        {
                            "persist": "persist-check.mjs",
                            "transfer": "transfer-check.mjs",
                            "memory": "memory-check.mjs",
                            "extract": "browser-check.mjs",
                            "smoke": "smoke.mjs",
                            "scenario": "scenario-check.mjs",
                            "muse": "muse-check.mjs",
                            "vault": "vault-check.mjs",
                            "rc6": "rc6-check.mjs",
                            "actions": "action-check.mjs",
                            "cloud": "cloud-check.mjs",
                            "workbench": "workbench-check.mjs",
                        }[os.getenv("UI_CASE", "smoke")],
                    ],
                    cwd=front,
                    check=True,
                    timeout=300,
                    env={
                        k: os.environ[k]
                        for k in (
                            "PATH",
                            "HOME",
                            "APP_PASSWORD",
                            "TEST_OTP",
                            "DOMAIN",
                            "SCREEN_DIR",
                            "FIXTURE_DIR",
                        )
                    },
                )
        finally:
            server.should_exit = True
            t.join(5)
    finally:
        redis.shutdown()
        pg.cleanup()

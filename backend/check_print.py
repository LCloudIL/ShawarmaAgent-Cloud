"""Local HTTPS browser smoke test, temporary database. Run after the UI build."""

import os, tempfile, secrets, subprocess, socket, threading, time
from pathlib import Path
from contextlib import nullcontext
from scenario_ui import fixture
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
        try:
            with fixture(m) if os.getenv("UI_CASE") == "scenario" else nullcontext():
                subprocess.run(
                    [
                        "node",
                        {
                            "persist": "persist-check.mjs",
                            "transfer": "transfer-check.mjs",
                            "memory": "memory-check.mjs",
                            "extract": "browser-check.mjs",
                            "smoke": "smoke.mjs",
                            "scenario": "print-check.mjs",
                        }[os.getenv("UI_CASE", "smoke")],
                    ],
                    cwd=front,
                    check=True,
                    timeout=165,
                    env={
                        k: os.environ[k]
                        for k in (
                            "PATH",
                            "HOME",
                            "APP_PASSWORD",
                            "TEST_OTP",
                            "DOMAIN",
                            "SCREEN_DIR",
                        )
                    },
                )
        finally:
            server.should_exit = True
            t.join(5)
    finally:
        redis.shutdown()
        pg.cleanup()

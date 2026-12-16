"""Only synthetic ephemeral enrollment data. No owner configuration is read."""

import secrets, time
import access, pyotp, pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from redislite import Redis


def test_device_lifecycle(tmp_path, monkeypatch):
    cache = Redis()
    try:
        f = tmp_path / "mock"
        monkeypatch.setenv("TOTP_FILE", str(f))
        with pytest.raises(RuntimeError):
            access.seed()
        totp = pyotp.TOTP(pyotp.random_base32())
        f.write_text(totp.secret)
        password = secrets.token_hex(30)
        app = FastAPI()
        access.install(app, cache, secrets.token_hex(32), password)
        with TestClient(app, base_url="https://test.local") as first, TestClient(
            app, base_url="https://test.local"
        ) as second:
            assert first.get("/api/devices").status_code == 401
            assert (
                first.post("/api/login", json={"password": password}).status_code == 422
            )
            res = first.post(
                "/api/login",
                json={
                    "password": password,
                    "code": totp.at(time.time() - 30),
                    "remember": True,
                },
            )
            assert res.is_success
            assert (
                "Max-Age=2592000" in res.headers["set-cookie"]
                and "HttpOnly" in res.headers["set-cookie"]
                and "Secure" in res.headers["set-cookie"]
            )
            res = second.post(
                "/api/login", json={"password": password, "code": totp.now()}
            )
            assert res.is_success
            assert "Max-Age" not in res.headers["set-cookie"]
            items = first.get("/api/devices").json()
            assert len(items) == 2 and sum(d["current"] for d in items) == 1
            assert first.delete("/api/devices/others").is_success
            assert second.get("/api/devices").status_code == 401
            assert first.get("/api/devices").is_success
            assert first.post("/api/logout").is_success
            assert first.get("/api/devices").status_code == 401
    finally:
        cache.shutdown()

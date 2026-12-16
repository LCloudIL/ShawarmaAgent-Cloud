"""RC7 Live Browser tests: POST broker + SSRF, encrypted browser_sessions, Watch/Remote direct keyboard & extend."""

from __future__ import annotations

import base64
import json
import sys
import tempfile
from pathlib import Path

import httpx
import pgserver
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pilot
import provider_vault
import watch


@pytest.fixture(scope="module")
def pg_engine():
    tmp = tempfile.TemporaryDirectory()
    pg = pgserver.get_server(tmp.name + "/pg")
    eng = create_engine(pg.get_uri().replace("postgresql://", "postgresql+psycopg://"))
    yield eng
    eng.dispose()
    pg.cleanup()
    tmp.cleanup()


def test_encrypted_browser_sessions_roundtrip(pg_engine, monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "s" * 40)
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("BROWSER_POLICY", "public")

    with pg_engine.begin() as c:
        c.execute(text("CREATE TABLE IF NOT EXISTS chats(id text primary key, title text not null default 'Chat', updated timestamptz default now())"))
        c.execute(text("CREATE TABLE IF NOT EXISTS jobs(seq bigserial primary key, id text unique not null, chat_id text not null references chats, prompt text not null, status text not null default 'queued', result text, phase text, created_at timestamptz default now())"))
        provider_vault.init(c)
        pilot.init(c)
        watch.init(c)
        c.execute(text("DELETE FROM browser_sessions"))

    state = {
        "cookies": [{"name": "session_token", "value": "top-secret-cookie-999", "domain": "example.com", "path": "/"}],
        "origins": [{"origin": "https://example.com", "localStorage": [{"name": "k", "value": "v"}]}],
    }
    sid = pilot.save_browser_session(pg_engine, "Мой GitHub", "example.com", state)
    loaded = pilot.load_browser_session(pg_engine, sid)
    assert loaded == state

    # Verify API never leaks raw cookie values
    app = FastAPI()
    owner = lambda: "owner"
    pilot.install(app, pg_engine, owner)
    watch.install(app, pg_engine, owner)
    client = TestClient(app)

    r = client.get("/api/browser/sessions")
    assert r.status_code == 200
    assert "top-secret-cookie-999" not in r.text
    assert r.json()["sessions"][0]["cookie_count"] == 1
    assert client.delete(f"/api/browser/sessions/{sid}").status_code == 200
    assert client.get("/api/browser/sessions").json()["sessions"] == []


def test_post_broker_ssrf_and_set_cookie(monkeypatch):
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("BROWSER_POLICY", "public")

    # 1. SSRF must still block POST to private/metadata IPs
    with pytest.raises(ValueError):
        pilot.fetch("https://169.254.169.254/latest/meta-data", method="POST", req_body_b64=base64.b64encode(b"a=1").decode())

    # 2. Public POST passes body & returns Set-Cookie list
    monkeypatch.setattr(
        pilot,
        "_check_dns",
        lambda host: [pilot.ipaddress.ip_address("93.184.216.34")],
    )

    class _FakeResp:
        status_code = 200
        headers = httpx.Headers([("content-type", "text/html"), ("set-cookie", "sid=abc123; Path=/")])

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def raise_for_status(self):
            pass

        def iter_raw(self, n):
            yield b"<h1>Welcome</h1>"

    seen = {}

    class _FakeClient:
        def __init__(self, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def stream(self, method, url, headers=None, content=None, extensions=None):
            seen["method"] = method
            seen["content"] = content
            seen["headers"] = headers
            return _FakeResp()

    monkeypatch.setattr(httpx, "Client", _FakeClient)
    out = pilot.fetch(
        "https://example.com/login",
        method="POST",
        req_headers={"content-type": "application/x-www-form-urlencoded", "cookie": "old=1"},
        req_body_b64=base64.b64encode(b"user=bro").decode(),
        allow_error_status=True,
    )
    assert seen["method"] == "POST"
    assert seen["content"] == b"user=bro"
    assert out["set_cookies"] == ["sid=abc123; Path=/"]


def test_watch_direct_keyboard_extend_and_save_session(pg_engine, monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "s" * 40)
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("BROWSER_POLICY", "public")

    with pg_engine.begin() as c:
        c.execute(text("INSERT INTO chats(id,title) VALUES('wchat','Watch') ON CONFLICT DO NOTHING"))
        c.execute(text("DELETE FROM jobs WHERE id='wjob1'"))
        c.execute(text("INSERT INTO jobs(id,chat_id,prompt,status) VALUES('wjob1','wchat','/browse flow1','running')"))
        c.execute(
            text(
                """INSERT INTO pilot_watch(job_id,pause,frame,live_frame)
                VALUES('wjob1',true,:f,:lf)"""
            ),
            {
                "f": json.dumps({"step": 3, "manual": True, "host": "example.com", "tabs": 1, "current": 0, "frame": "AAA"}),
                "lf": json.dumps({"frame": "BBB", "host": "example.com", "ts": 123456, "cdp": True}),
            },
        )

    app = FastAPI()
    owner = lambda: "owner"
    pilot.install(app, pg_engine, owner)
    watch.install(app, pg_engine, owner)
    client = TestClient(app)

    state = client.get("/api/watch/wjob1").json()
    assert state["live_frame"]["cdp"] is True

    # Test direct keyboard type, extend, save_session, and goto
    for act in (
        {"action": "type", "value": "hello@example.com"},
        {"action": "key", "value": "Enter"},
        {"action": "extend", "value": ""},
        {"action": "save_session", "value": "Work"},
        {"action": "goto", "value": "https://example.com/dashboard"},
    ):
        with pg_engine.begin() as c:
            c.execute(text("UPDATE pilot_watch SET command=NULL WHERE job_id='wjob1'"))
        r = client.post("/api/watch/wjob1", json={"mode": "manual", "step": 3, "next": act})
        assert r.status_code == 200, f"Action {act} failed: {r.text}"

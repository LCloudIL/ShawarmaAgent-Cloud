from types import SimpleNamespace
import base64, tempfile, os
import pgserver, pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
import pilot, watch


def test_flow(monkeypatch):
    monkeypatch.setenv("BROWSER_HOSTS", "fixture.example")
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    with tempfile.TemporaryDirectory() as d:
        pg = pgserver.get_server(d)
        db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        try:
            with db.begin() as c:
                for s in (
                    "CREATE TABLE chats(id text primary key)",
                    "INSERT INTO chats VALUES ('a'),('b')",
                    "CREATE TABLE jobs(id text primary key,seq bigserial,chat_id text,status text,phase text,created_at timestamptz default now())",
                    "INSERT INTO jobs(id,chat_id,status) VALUES ('1','a','running')",
                ):
                    c.execute(text(s))
                pilot.init(c)
                watch.init(c)
            app = FastAPI()
            pilot.install(app, db, lambda: True)
            with TestClient(app) as api:
                path = "/api/pilot?chat_id=a"
                flow = dict(
                    name="News",
                    url="https://fixture.example/",
                    steps=[{"action": "extract", "selector": "h1"}],
                )
                fid = api.post(path, json=flow).json()["id"]
                assert api.get("/api/pilot?chat_id=b").json()["flows"] == []
                assert (
                    api.post(
                        path, json={**flow, "url": "http://fixture.example/"}
                    ).status_code
                    == 422
                )
                job = SimpleNamespace(id="1", chat_id="a", prompt="/browse " + fid)

                def render(data, update, control):
                    update(["Opening"])
                    return dict(
                        text="Heading",
                        images=[base64.b64encode(b"\xff\xd8mock").decode()],
                        log=["ok"],
                        error="",
                    )

                monkeypatch.setattr(pilot, "render", render)
                assert pilot.run(db, job, None) == "Heading"
                assert api.get(path).json()["runs"][0]["images"] == 1
                assert api.get("/api/pilot/image/1/0").status_code == 200
                assert api.delete("/api/pilot/" + fid + "?chat_id=a").is_success
                assert api.get(path).json()["flows"] == []
        finally:
            db.dispose()
            pg.cleanup()


def test_browser_policies_and_ssrf(monkeypatch):
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("DOMAIN", "example.com")

    # (a) BROWSER_POLICY=public allows any public HTTPS address even with empty BROWSER_HOSTS
    monkeypatch.setenv("BROWSER_POLICY", "public")
    monkeypatch.setenv("BROWSER_HOSTS", "")
    assert pilot.enabled() is True
    assert pilot.validate("https://example.org/docs") == "example.org"
    assert pilot.validate("https://ru.wikipedia.org/wiki/Test") == "ru.wikipedia.org"

    # (b) Private, loopback, metadata, CGNAT, IPv6 loopback/ULA/link-local are always rejected
    for bad in (
        "https://127.0.0.1/",
        "https://10.0.0.1/",
        "https://169.254.169.254/latest/meta-data",
        "https://100.64.0.1/",
        "https://[::1]/",
        "https://[fc00::1]/",
        "https://[fe80::1]/",
        "https://localhost/",
        "https://example.com/",
    ):
        with pytest.raises(ValueError):
            pilot.validate(bad)

    # (c) BROWSER_POLICY=allowlist permits only listed hosts
    monkeypatch.setenv("BROWSER_POLICY", "allowlist")
    monkeypatch.setenv("BROWSER_HOSTS", "allowed.example")
    assert pilot.enabled() is True
    assert pilot.validate("https://allowed.example/page") == "allowed.example"
    with pytest.raises(ValueError):
        pilot.validate("https://other.example/page")

    # (d) BROWSER_POLICY=off disables browser regardless of ENABLE_BROWSER
    monkeypatch.setenv("BROWSER_POLICY", "off")
    assert pilot.enabled() is False
    with pytest.raises(ValueError):
        pilot.validate("https://allowed.example/page")

    # (e) http://, custom port :8443, and user:pass@host are rejected in every mode
    monkeypatch.setenv("BROWSER_POLICY", "public")
    for bad in (
        "http://example.org/",
        "https://example.org:8443/",
        "https://user:pass@example.org/",
    ):
        with pytest.raises(ValueError):
            pilot.validate(bad)

    # (f) Redirect to a private address is rejected and logged
    import httpx
    import socket

    def fake_addr(host, port, type=None):
        if host == "public.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", 443))]

    class FakeStream:
        status_code = 302
        headers = {"location": "https://internal-target.example/secret"}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    class FakeClient:
        def __init__(self, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def stream(self, *a, **kw):
            return FakeStream()

    monkeypatch.setattr(socket, "getaddrinfo", fake_addr)
    monkeypatch.setattr(httpx, "Client", FakeClient)
    with pytest.raises(ValueError):
        pilot.fetch("https://public.example/start")


from datetime import datetime, timezone, timedelta
from tempfile import TemporaryDirectory
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
import pgserver
from automations import q, init, install, tick, completed
from test_automations import enqueue


def test_windows_manual_and_late():
    with TemporaryDirectory() as path:
        pg = pgserver.get_server(path)
        db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        try:
            with db.begin() as c:
                q(
                    c,
                    "CREATE TABLE chats(id text primary key,title text,updated timestamptz)",
                )
                q(c, "INSERT INTO chats(id) VALUES ('a'),('b')")
                q(
                    c,
                    "CREATE TABLE jobs(seq bigserial,id text primary key,chat_id text,prompt text,status text default 'queued',result text,created_at timestamptz default now())",
                )
                init(c)
            app = FastAPI()
            install(app, db, lambda: True)
            with TestClient(app) as client:
                path = "/api/automations"
                spec = {
                    "chat_id": "a",
                    "prompt": "review",
                    "cron": "* * * * *",
                    "skip_late": True,
                    "remaining": 1,
                }
                now = datetime.now(timezone.utc)
                assert (
                    client.post(
                        path,
                        json={
                            **spec,
                            "ends_at": (now - timedelta(hours=1)).isoformat(),
                        },
                    ).status_code
                    == 422
                )
                rid = client.post(path, json=spec).json()["id"]
                with db.begin() as c:
                    q(c, "UPDATE automations SET next_at=now()-interval '45 minutes'")
                    tick(c, enqueue)
                    assert not q(c, "SELECT count(*) FROM jobs").scalar()
                assert client.post(path + "/" + rid + "/run").is_success
                with db.begin() as c:
                    assert q(c, "SELECT remaining FROM automations").scalar() == 1
                    q(c, "UPDATE automations SET next_at=now()-interval '2 minutes'")
                    tick(c, enqueue)
                    assert q(c, "SELECT count(*) FROM jobs").scalar() == 2
                assert client.post(path + "/" + rid + "/run").status_code == 409
                assert client.post(
                    path,
                    json={
                        "chat_id": "b",
                        "prompt": "Before {{result}} after",
                        "source_id": "a",
                        "forward_result": True,
                    },
                ).is_success
                with db.begin() as c:
                    jid = (
                        q(
                            c,
                            "UPDATE jobs SET status='done',result='value' RETURNING id",
                        )
                        .first()
                        .id
                    )
                    completed(c, "a", jid, "done", enqueue)
                    output = q(c, "SELECT prompt FROM jobs WHERE chat_id='b'").scalar()
                    assert "{{result}}" not in output and "value" in output
        finally:
            db.dispose()
            pg.cleanup()

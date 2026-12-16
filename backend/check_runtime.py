"""Run standalone with pgserver, redislite and requirements installed; no external services."""

import os, secrets, tempfile, time
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from celery.beat import Service
from threading import Thread
import pyotp
from pathlib import Path
import pgserver
from redislite import Redis
from fastapi.testclient import TestClient
from celery.contrib.testing.worker import start_worker


def check():
    with tempfile.TemporaryDirectory() as tmp:
        pg = pgserver.get_server(tmp)
        redis = Redis()
        try:
            os.environ.update(
                APP_PASSWORD=secrets.token_hex(20),
                SECRET_KEY=secrets.token_hex(32),
                AI_MODEL="fake",
                DOMAIN="test.local",
                DATABASE_URL=pg.get_uri().replace(
                    "postgresql://", "postgresql+psycopg://"
                ),
                REDIS_URL="unix://" + redis.socket_file,
            )
            os.environ["TOTP_FILE"] = tmp + "/test_totp"
            factor = pyotp.TOTP(pyotp.random_base32())
            Path(os.environ["TOTP_FILE"]).write_text(factor.secret)
            import main as m

            m.celery.conf.broker_url = "redis+socket://" + redis.socket_file
            with TestClient(
                m.app, base_url="https://test.local"
            ) as client, patch.object(m.provider, "generate", return_value="ok") as ai:
                assert client.get("/api/state").status_code == 401
                assert client.post(
                    "/api/login",
                    json={"password": m.password, "code": factor.at(time.time() - 30)},
                ).is_success
                assert (
                    client.post(
                        "/api/jobs",
                        json={"prompt": "hello"},
                        headers={"Origin": "https://other.test"},
                    ).status_code
                    == 403
                )
                cid = client.post("/api/jobs", json={"prompt": "hello"}).json()[
                    "chat_id"
                ]

                def state():
                    return client.get("/api/state").json()

                job = state()["jobs"][0]["id"]
                assert client.delete("/api/jobs/" + job).is_success
                for interval in [0, 15]:
                    data = dict(
                        prompt="scheduled",
                        chat_id=cid,
                        next_at=(
                            datetime.now(timezone.utc) + timedelta(hours=1)
                        ).isoformat(),
                        interval_minutes=interval,
                    )
                    assert client.post("/api/schedules", json=data).is_success
                with m.db.begin() as c:
                    m.q(c, "update schedules set next_at=now()-interval '2 hours'")
                assert client.post("/api/logout").is_success
                assert client.get("/api/state").status_code == 401
                with start_worker(
                    m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
                ):
                    beat = Service(
                        app=m.celery,
                        schedule_filename=tmp + "/test-beat",
                        max_interval=0.5,
                    )
                    thread = Thread(target=beat.start, daemon=True)
                    thread.start()
                    try:
                        for _ in range(160):
                            with m.db.begin() as c:
                                done = m.q(
                                    c, "select count(*) from jobs where status='done'"
                                ).scalar()
                            if done == 2:
                                break
                            time.sleep(0.1)
                        assert done == 2
                    finally:
                        beat.stop()
                        thread.join(timeout=3)
                    assert not thread.is_alive()
                client.post(
                    "/api/login", json={"password": m.password, "code": factor.now()}
                )
                a = state()
                assert len(a["schedules"]) == 1 and len(a["jobs"]) == 3
                assert a["jobs"][2]["status"] == "cancelled"
                m.execute(a["jobs"][0]["id"])
                assert ai.call_count == 2 and len(ai.call_args.args[0]) == 3
                assert client.delete(
                    "/api/schedules/" + a["schedules"][0]["id"]
                ).is_success
                print(
                    "PASS: login/logout, cancellation, missed intervals, offline execution, duplicate delivery, chat order"
                )
                target = client.post("/api/setup", json={"title": "Analysis"}).json()[
                    "chat_id"
                ]
                assert client.post(
                    "/api/library?chat_id=" + cid,
                    json={
                        "scope": "chat",
                        "kind": "memory",
                        "title": "Fact",
                        "body": "peach",
                    },
                ).is_success
                assert client.post(
                    "/api/automations",
                    json={
                        "chat_id": target,
                        "source_id": cid,
                        "prompt": "Review",
                        "forward_result": True,
                        "remaining": 1,
                    },
                ).is_success
                assert client.post(
                    "/api/jobs", json={"chat_id": cid, "prompt": "/tools 12+5"}
                ).is_success
                ai.side_effect = ['{"tool":"calculate","args":{"expr":"12+5"}}', "17"]
                m.execute(state()["jobs"][0]["id"])
                assert "peach" in str(ai.call_args.args[0])
                assert client.get("/api/tool-log?chat_id=" + cid).json()["log"][0]["ok"]
                follow = state()["jobs"][0]
                assert follow["chat_id"] == target and "17" in follow["prompt"]
                members = [
                    client.post(
                        "/api/teams/profiles", json={"name": n, "instructions": n}
                    ).json()["id"]
                    for n in ["one", "two"]
                ]
                team = client.post(
                    "/api/teams/profiles", json={"name": "both", "members": members}
                ).json()["id"]
                assert client.put(
                    "/api/teams/selection/" + target, json={"profile_id": team}
                ).is_success
                from threading import Barrier

                barrier = Barrier(2)

                def specialist(messages):
                    assert "peach" not in str(messages)
                    if messages[0]["content"] in ("one", "two"):
                        barrier.wait(timeout=4)
                        return "draft"
                    return "two results"

                ai.side_effect = specialist
                m.execute(follow["id"])
                assert state()["jobs"][0]["result"] == "two results"
                assert (
                    client.get("/api/models/" + target).json()["totals"]["calls"] == 3
                )
                print(
                    "PASS: scoped memory -> tool -> chained job -> parallel specialists -> synthesis -> ledger"
                )
                lab_path = "/api/lab/" + target
                import base64

                source = base64.b64encode(b"first").decode()
                other = base64.b64encode(b"second").decode()
                with patch.dict(os.environ, ENABLE_COMPUTE="1"):
                    assert client.put(
                        lab_path, json={"version": 0, "files": {"a.txt": source}}
                    ).is_success
                    jid = client.post(
                        lab_path + "/runs",
                        json=dict(
                            version=1,
                            inputs=["a.txt"],
                            outputs=["b.txt"],
                            code="print(42)",
                            language="python",
                        ),
                    ).json()["id"]
                    assert client.put(
                        lab_path, json={"version": 1, "files": {"a.txt": other}}
                    ).is_success

                    def mock_runner(data):
                        assert data["inputs"] == {"a.txt": source}
                        return {"exit": 0, "output": "42", "files": {"b.txt": source}}

                    with patch.object(m.lab, "_exchange", side_effect=mock_runner):
                        m.execute(jid)
                    detail = client.get(lab_path + "/runs/" + jid).json()
                    assert (
                        detail["artifacts"] == {"b.txt": source}
                        and detail["status"] == "done"
                    )
                    assert client.get(lab_path).json()["files"] == {"a.txt": other}
                    print(
                        "PASS: Lab API -> PostgreSQL snapshot -> mock sandbox -> output without overwriting newer edit"
                    )
                if os.getenv("CHECK_CHROMIUM") == "1":
                    from pilot_smoke import check as check_browser

                    check_browser(m, client, cid)
                assert client.put(
                    "/api/setup/" + cid,
                    json=dict(title="Isolated", use_history=False, use_memory=False),
                ).is_success
                item = client.post(
                    "/api/spaces/chats/" + cid + "/files",
                    files={"file": ("note.txt", b"private note\nselected")},
                ).json()
                pieces = [{"id": item["id"], "excerpt": "selected"}]
                assert (
                    client.post(
                        "/api/jobs",
                        json=dict(chat_id=target, prompt="check", pieces=pieces),
                    ).status_code
                    == 422
                )
                assert client.post(
                    "/api/jobs", json=dict(chat_id=cid, prompt="check", pieces=pieces)
                ).is_success
                ai.side_effect = None
                ai.return_value = "ok"
                m.execute(state()["jobs"][0]["id"])
                messages = ai.call_args.args[0]
                assert (
                    len(messages) == 1
                    and "selected" in str(messages)
                    and "private note" not in str(messages)
                    and "peach" not in str(messages)
                )
                assert client.post(
                    "/api/jobs", json=dict(chat_id=cid, prompt="another")
                ).is_success
                m.execute(state()["jobs"][0]["id"])
                assert ai.call_args.args[0] == [{"role": "user", "content": "another"}]
                print(
                    "PASS: memory/history control, one-shot selection, cross-chat attachment rejection"
                )
                m.celery.close()
        finally:
            redis.shutdown()
            pg.cleanup()


if __name__ == "__main__":
    check()

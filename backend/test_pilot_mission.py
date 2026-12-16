"""Mission snapshots and normal browser jobs, without a browser or a model."""

import json
from unittest.mock import Mock

import pgserver
import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

import pilot, watch
from pilot import JobError, q


@pytest.fixture
def session(tmp_path, monkeypatch):
    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("BROWSER_HOSTS", "fixture.example")
    monkeypatch.setattr(pilot, "render", Mock(side_effect=AssertionError))
    pg = pgserver.get_server(str(tmp_path))
    db = create_engine(pg.get_uri().replace("postgresql://", "postgresql+psycopg://"))
    try:
        with db.begin() as c:
            q(c, "CREATE TABLE chats(id text PRIMARY KEY)")
            q(c, "INSERT INTO chats VALUES ('a')")
            q(
                c,
                """CREATE TABLE jobs(id text PRIMARY KEY, seq bigserial, chat_id text,
                status text DEFAULT 'running', prompt text, phase text, result text)""",
            )
            pilot.init(c)
            watch.init(c)

        def owner(x_owner: str = Header("")):
            if not x_owner:
                raise HTTPException(401)

        app = FastAPI()
        watch.install(app, db, owner)
        with TestClient(app, headers={"x-owner": "1"}) as api:
            yield db, api
    finally:
        db.dispose()
        pg.cleanup()


def job(db, jid, prompt):
    with db.begin() as c:
        return q(
            c,
            "INSERT INTO jobs(id,chat_id,prompt) VALUES(:i,'a',:p) RETURNING *",
            i=jid,
            p=prompt,
        ).one()


def flow():
    return pilot.Flow(
        id="a" * 32,
        name="Reviewed",
        url="https://fixture.example/",
        steps=[{"action": "extract", "selector": "h1"}],
    )


@pytest.mark.parametrize("guide", [False, True])
def test_approved_snapshot(session, monkeypatch, guide):
    db, api = session
    j = job(db, "1", "/mission browser · is this a question?")
    path = "/api/watch/1"
    approved = flow()
    reviewed = approved.model_dump()
    generate = Mock()
    with db.begin() as c:
        # Even a read of the saved flow table must fail this test.
        q(c, "DROP TABLE pilot_flows")
    assert api.get(path).status_code == 404
    assert api.post(path, json={"mode": "stop"}).status_code == 409
    assert api.get(path).status_code == 404

    def render(data, update, control):
        assert data == {**reviewed, "monitor": True}
        update(["open"])
        assert api.get(path, headers={"x-owner": ""}).status_code == 401
        assert api.get(path).json()["pause"] is guide
        assert control({"step": 0})["next"]["action"] == (
            "take" if guide else "continue"
        )
        if not guide:
            assert api.post(path, json={"mode": "pause"}).is_success
            assert control({"step": 1})["next"]["action"] == "take"
        assert control({"step": 2, "manual": True, "host": "fixture.example"}) is None
        assert api.post(path, json={"mode": "resume", "step": 1}).status_code == 409
        manual = {"mode": "manual", "step": 2, "next": {"action": "back"}}
        assert api.post(path, json=manual).is_success
        assert control(None)["next"]["action"] == "back"
        assert control({"step": 3, "manual": True, "host": "fixture.example"}) is None
        assert api.post(path, json={"mode": "resume", "step": 3}).is_success
        assert control(None) == {"step": 3, "next": {"action": "resume"}}
        return dict(text="Heading", images=[], log=["ok"], error="")

    monkeypatch.setattr(pilot, "render", render)
    assert pilot.run(db, j, generate, approved_flow=approved, guide=guide) == "Heading"
    generate.assert_not_called()
    assert approved.model_dump() == reviewed
    state = api.get(path).json()
    assert state["ended"] and not state["frame"] and not state["waiting"]
    assert api.post(path, json={"mode": "pause"}).status_code == 409


def test_mission_guards(session, monkeypatch):
    db, api = session
    approved = flow()
    j = job(db, "1", "/mission browser · reviewed")
    other = job(db, "2", "/mission browserish · unrelated")
    with db.begin() as c:
        q(c, "INSERT INTO pilot_watch(job_id) VALUES('2')")
        q(c, "DROP TABLE pilot_flows")
    assert api.get("/api/watch/2").status_code == 404
    assert api.post("/api/watch/2", json={"mode": "stop"}).status_code == 409
    for target, snapshot in [(j, None), (j, approved.model_dump()), (other, approved)]:
        with pytest.raises(JobError):
            pilot.run(db, target, None, approved_flow=snapshot)
    monkeypatch.setenv("BROWSER_HOSTS", "different.example")
    with pytest.raises(JobError):
        pilot.run(db, j, None, approved_flow=approved)
    assert api.get("/api/watch/1").status_code == 404
    pilot.render.assert_not_called()


def test_studio_and_live(session, monkeypatch):
    db, api = session
    saved = flow()
    with db.begin() as c:
        q(
            c,
            "INSERT INTO pilot_flows VALUES(:i,'a',CAST(:d AS jsonb))",
            i=saved.id,
            d=saved.model_dump_json(),
        )
    generate = Mock(return_value="summary")
    for command in ("browse", "guide", "remote"):
        live = command == "remote"
        prompt = "/remote" if live else f"/{command} {saved.id} question?"
        j = job(db, command, prompt)
        if live:
            with db.begin() as c:
                q(
                    c,
                    "INSERT INTO pilot_live(job_id,url) VALUES('remote',:u)",
                    u=saved.url,
                )

        def render(data, update, control):
            assert data["url"] == saved.url
            if live:
                assert data["interactive"] and control({"step": 0}) is None
            else:
                assert data["monitor"]
                assert api.get("/api/watch/" + command).json()["pause"] == (
                    command == "guide"
                )
            return dict(text="Heading", images=[], log=[], error="")

        monkeypatch.setattr(pilot, "render", render)
        assert pilot.run(db, j, generate) == ("Heading" if live else "summary")
    assert generate.call_count == 2
    assert (
        json.loads(generate.call_args.args[0][-1]["content"])["question"] == "question?"
    )

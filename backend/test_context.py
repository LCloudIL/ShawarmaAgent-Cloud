"""Context indicator/cap: estimator, resolver, endpoint, snapshot, QA minors."""

import importlib
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

import httpx
import pgserver
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

import models_ui as m
import spaces
import teams


def test_estimator_vectors():
    assert m.estimate_tokens("") == 0
    assert m.estimate_tokens("abc") == 1
    assert m.estimate_tokens("привет мир") == 4  # ceil(10/3)
    assert m.estimate_tokens("😀😀😀") == 1  # code points, not UTF-16 units
    code = "```python\nx = {1: [2, 3]}\n```"
    assert m.estimate_tokens(code) > (len(code) + 2) // 3
    assert m.estimate_message("abc") == 5


def test_context_budget_matrix():
    auto_known = m.context_budget(None, 128000, 4096)
    assert auto_known["effective_cap"] == 128000
    assert auto_known["output_reserve"] == 4096
    assert auto_known["input_budget"] == 128000 - 4096 - 2560
    capped = m.context_budget(32000, 128000, None)
    assert capped["effective_cap"] == 32000
    assert capped["output_reserve"] == 8000
    assert capped["safety_reserve"] == 640
    assert capped["input_budget"] == 32000 - 8000 - 640
    above_window = m.context_budget(256000, 128000, 8192)
    assert above_window["effective_cap"] == 128000
    unknown = m.context_budget(None, None, None)
    assert unknown["effective_cap"] is None
    assert unknown["input_budget"] is None
    cap_unknown_window = m.context_budget(64000, None, None)
    assert cap_unknown_window["effective_cap"] == 64000


def test_trim_history_keeps_newest_chronological():
    rows = [
        {"prompt": "new " + "x" * 300, "result": "y" * 300},
        {"prompt": "mid " + "x" * 300, "result": "y" * 300},
        {"prompt": "old " + "x" * 300, "result": "y" * 300},
    ]
    one = m.history_row_tokens(rows[0])
    kept, tokens = m.trim_history(rows, one * 2, 0)
    assert [r["prompt"][:3] for r in kept] == ["mid", "new"]
    assert tokens == one * 2
    kept_all, _ = m.trim_history(rows, None, 10**9)
    assert len(kept_all) == 3
    kept_none, _ = m.trim_history(rows, 100, 100)
    assert kept_none == []


def test_json_depth_balance():
    assert spaces._json_depth('{"a": [1, {"b": "}]"}]}') == 3
    assert spaces._json_depth('{"a": 1]') > 200
    assert spaces._json_depth('{"a": "unterminated}') > 200
    assert spaces._json_depth("[1, 2}") > 200
    assert spaces._json_depth("]" * 5) > 200


@pytest.fixture()
def app_ctx(monkeypatch):
    with tempfile.TemporaryDirectory() as tmp:
        pg = pgserver.get_server(tmp, cleanup_mode="delete")
        try:
            url = pg.get_uri().replace("postgresql://", "postgresql+psycopg://", 1)
            totp_path = Path(tmp) / "owner_totp"
            totp_path.write_text("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP")
            monkeypatch.setenv("TOTP_FILE", str(totp_path))
            monkeypatch.setenv("DOMAIN", "localhost")
            monkeypatch.setenv("DATABASE_URL", url)
            monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6379/0")
            monkeypatch.setenv("APP_PASSWORD", "test-pass-context-123")
            monkeypatch.setenv("SECRET_KEY", "context-test-secret-key-32-chars!!")
            monkeypatch.setenv("AI_PROVIDER", "demo")
            monkeypatch.setenv("AI_MODEL", "demo-model")
            import main as main_module

            importlib.reload(main_module)
            main_module.app.dependency_overrides[main_module.owner] = (
                lambda: "owner"
            )
            with TestClient(
                main_module.app, base_url="https://localhost"
            ) as client:
                client.headers.update({"origin": "https://localhost"})
                yield main_module, client
            main_module.app.dependency_overrides.clear()
            main_module.db.dispose()
        finally:
            pg.cleanup()


def _seed(main_module):
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "INSERT INTO chats(id,title,instructions) VALUES('c1','Chat','Будь краток')",
        )
        main_module.q(
            c,
            """INSERT INTO provider_connections(id,name,kind,base_url,api_key_enc,model)
            VALUES('p1','Prov','openai','https://example.invalid','x','model-a')""",
        )
        main_module.q(
            c,
            """INSERT INTO provider_models(id,provider_id,model_id,name,context_window,max_output,supports_reasoning)
            VALUES('pm1','p1','model-a','Model A',128000,4096,NULL)""",
        )
        main_module.q(
            c,
            """INSERT INTO jobs(id,chat_id,prompt,result,status)
            VALUES('j1','c1','вопрос','ответ','done')""",
        )
        main_module.q(
            c,
            """INSERT INTO model_usage(chat_id,profile,provider,model,input_tokens,output_tokens)
            VALUES('c1','default','Prov','model-a',1234,56)""",
        )


def test_context_endpoint_actual_vs_estimate(app_ctx):
    main_module, client = app_ctx
    _seed(main_module)
    r = client.get("/api/settings/chats/c1/context")
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["actual"]["input_tokens"] == 1234
    assert data["estimate"]["method"] == "heuristic_v1"
    assert data["estimate"]["input_tokens"] > 0
    assert "memory" in data["estimate"]["excludes"]
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["sources"]["context_cap"] == "auto"
    assert data["executor"]["source"] == "none"
    assert client.get("/api/settings/chats/nope/context").status_code == 404


def test_cap_resolver_and_settings_api(app_ctx):
    main_module, client = app_ctx
    _seed(main_module)
    # Global cap + model.
    r = client.put(
        "/api/settings/chat-defaults",
        json={
            "provider_id": "p1",
            "model_id": "model-a",
            "thinking_level": "low",
            "use_memory": True,
            "use_history": True,
            "context_cap": 64000,
        },
    )
    assert r.status_code == 200, r.text
    data = client.get("/api/settings/chats/c1/context").json()
    assert data["settings"]["context_cap"] == 64000
    assert data["settings"]["sources"]["context_cap"] == "global"
    assert data["model"]["context_window"] == 128000
    assert data["model"]["supports_reasoning"] is None  # unknown stays unknown
    assert data["budget"]["effective_cap"] == 64000
    assert data["budget"]["explicit_cap"] is True
    # Old client omitting context_cap must not erase it.
    r = client.put(
        "/api/settings/chat-defaults",
        json={
            "provider_id": "p1",
            "model_id": "model-a",
            "thinking_level": "low",
            "use_memory": True,
            "use_history": True,
        },
    )
    assert r.status_code == 200
    assert client.get("/api/settings/chat-defaults").json()["context_cap"] == 64000
    # Invalid cap rejected.
    r = client.put(
        "/api/settings/chat-defaults",
        json={"provider_id": None, "model_id": None, "context_cap": 12345},
    )
    assert r.status_code == 422
    # Per-chat override cap wins; NULL cap inherits global.
    r = client.put(
        "/api/settings/chats/c1",
        json={
            "overrides": True,
            "values": {
                "provider_id": "p1",
                "model_id": "model-a",
                "thinking_level": "high",
                "use_memory": False,
                "use_history": True,
                "context_cap": 32000,
            },
        },
    )
    assert r.status_code == 200, r.text
    data = client.get("/api/settings/chats/c1/context").json()
    assert data["settings"]["context_cap"] == 32000
    assert data["settings"]["sources"]["context_cap"] == "override"
    assert data["settings"]["use_memory"] is False
    assert data["settings"]["thinking_level"] == "high"
    # Explicit Auto (0) in the override blocks the global cap.
    r = client.put(
        "/api/settings/chats/c1",
        json={
            "overrides": True,
            "values": {
                "provider_id": "p1",
                "model_id": "model-a",
                "thinking_level": "high",
                "use_memory": False,
                "use_history": True,
                "context_cap": 0,
            },
        },
    )
    assert r.status_code == 200, r.text
    data = client.get("/api/settings/chats/c1/context").json()
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["sources"]["context_cap"] == "override"
    assert data["budget"]["explicit_cap"] is False
    # Reset to inheritance.
    r = client.put("/api/settings/chats/c1", json={"overrides": False})
    assert r.status_code == 200
    data = client.get("/api/settings/chats/c1/context").json()
    assert data["settings"]["context_cap"] == 64000
    assert data["settings"]["sources"]["context_cap"] == "global"


def test_enqueue_snapshot_freezes_chat_settings(app_ctx):
    main_module, client = app_ctx
    _seed(main_module)
    client.put(
        "/api/settings/chat-defaults",
        json={
            "provider_id": "p1",
            "model_id": "model-a",
            "thinking_level": "medium",
            "use_memory": True,
            "use_history": True,
            "context_cap": 128000,
        },
    )
    with main_module.db.begin() as c:
        jid = main_module.enqueue(c, "c1", "привет")
    # Change settings after enqueue: snapshot must not move.
    client.put(
        "/api/settings/chat-defaults",
        json={
            "provider_id": None,
            "model_id": None,
            "thinking_level": "off",
            "use_memory": True,
            "use_history": True,
            "context_cap": None,
        },
    )
    with main_module.db.connect() as c:
        snap = c.execute(
            text("SELECT ai_snapshot FROM jobs WHERE id=:i"), {"i": jid}
        ).scalar()
    if isinstance(snap, str):
        snap = json.loads(snap)
    assert snap["chat"]["provider_id"] == "p1"
    assert snap["chat"]["model_id"] == "model-a"
    assert snap["chat"]["thinking_level"] == "medium"
    assert snap["chat"]["context_cap"] == 128000
    assert snap["members"] == [] and snap["profile_id"] is None


def test_damaged_team_fails_loudly(app_ctx):
    main_module, _client = app_ctx
    _seed(main_module)
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "INSERT INTO ai_profiles(id,name,instructions) VALUES('team1','Команда',NULL)",
        )
        main_module.q(
            c,
            "UPDATE jobs SET ai_snapshot=CAST(:s AS jsonb) WHERE id='j1'",
            s=json.dumps(
                {
                    "v": 1,
                    "profile_id": "team1",
                    "name": "Команда",
                    "kind": "team",
                    "members": [],
                }
            ),
        )
    with pytest.raises(ValueError, match="поврежд"):
        teams.run(main_module.db, "c1", "j1", [], lambda msgs: "ordinary")
    # Intentional ordinary snapshot still answers normally.
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "UPDATE jobs SET ai_snapshot=CAST(:s AS jsonb) WHERE id='j1'",
            s=json.dumps({"v": 1, "profile_id": None, "members": []}),
        )
    assert (
        teams.run(main_module.db, "c1", "j1", [], lambda msgs: "ordinary")
        == "ordinary"
    )


def test_generate_settings_snapshot_fallback(app_ctx, monkeypatch):
    main_module, _client = app_ctx
    _seed(main_module)
    with main_module.db.begin() as c:
        main_module.q(c, "DELETE FROM provider_connections WHERE id='p1'")
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("AI_MODEL", "demo-model")
    monkeypatch.setenv("AI_BASE_URL", "https://example.invalid")
    monkeypatch.setenv("AI_API_KEY", "test-key")
    reply = {
        "choices": [{"message": {"content": "ok"}}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 2},
    }
    with patch.object(
        httpx, "post", return_value=httpx.Response(200, json=reply)
    ) as post:
        out = m.generate(
            main_module.db,
            "c1",
            [{"role": "user", "content": "hi"}],
            settings_snapshot={
                "provider_id": "deleted-provider",
                "model_id": "gone",
                "thinking_level": "off",
                "context_cap": 32000,
            },
        )
    assert str(out) == "ok"
    # Vanished snapshot pair falls back to the chat/default model.
    assert post.call_args.kwargs["json"]["model"] == "demo-model"

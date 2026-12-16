"""RC5 forced context cap: validation, resolver, indicator, trim, snapshot.

A forced cap (context_cap_forced=true) is honoured even when the
catalog window is smaller or unknown: any int in 1024..10000000,
effective budget = the cap itself. Without forced only the preset
caps are accepted and effective = min(cap, window), as before.
"""

import importlib
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

import pgserver
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

import models_ui as m


def test_forced_budget_matrix():
    # The headline case: forced 1000K against a 128K catalog window.
    forced = m.context_budget(1000000, 128000, 4096, forced=True)
    assert forced["effective_cap"] == 1000000
    assert forced["context_cap_forced"] is True
    assert forced["forced_over_window"] is True
    assert forced["output_reserve"] == 4096
    assert forced["safety_reserve"] == 20000
    assert forced["input_budget"] == 1000000 - 4096 - 20000
    # Same cap without forced keeps the old min(cap, window).
    plain = m.context_budget(1000000, 128000, 4096)
    assert plain["effective_cap"] == 128000
    assert plain["context_cap_forced"] is False
    assert plain["forced_over_window"] is False
    # Custom forced value, unknown window: cap stands, warning flag on.
    custom = m.context_budget(777000, None, None, forced=True)
    assert custom["effective_cap"] == 777000
    assert custom["forced_over_window"] is True
    # Forced below the window is not "over window".
    under = m.context_budget(64000, 128000, None, forced=True)
    assert under["effective_cap"] == 64000
    assert under["context_cap_forced"] is True
    assert under["forced_over_window"] is False
    # Forced without a cap is meaningless and normalises away.
    auto = m.context_budget(None, 128000, 4096, forced=True)
    assert auto["effective_cap"] == 128000
    assert auto["context_cap_forced"] is False
    assert auto["forced_over_window"] is False
    unknown = m.context_budget(None, None, None, forced=True)
    assert unknown["effective_cap"] is None
    assert unknown["forced_over_window"] is False


def test_valid_context_cap_pairs():
    for preset in m.CONTEXT_CAPS:
        assert m.valid_context_cap(preset, forced=False)
        assert m.valid_context_cap(preset, forced=True)
    # Custom values need forced.
    assert not m.valid_context_cap(777000, forced=False)
    assert m.valid_context_cap(777000, forced=True)
    assert m.valid_context_cap(1024, forced=True)
    assert m.valid_context_cap(10000000, forced=True)
    assert not m.valid_context_cap(1023, forced=True)
    assert not m.valid_context_cap(10000001, forced=True)
    assert not m.valid_context_cap(-32000, forced=True)
    # Auto/inherit markers are always valid.
    assert m.valid_context_cap(None, forced=False)
    assert m.valid_context_cap(None, forced=True)
    assert m.valid_context_cap(0, forced=False)
    assert m.valid_context_cap(0, forced=True)
    # Types that merely compare equal to a preset are rejected.
    assert not m.valid_context_cap(True, forced=True)
    assert not m.valid_context_cap(64000.0, forced=False)
    assert not m.valid_context_cap("64000", forced=True)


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
            VALUES('pm1','p1','model-a','Model A',128000,4096,NULL),
                   ('pm2','p1','model-b','Model B',NULL,NULL,NULL)""",
        )
        main_module.q(
            c,
            """INSERT INTO jobs(id,chat_id,prompt,result,status)
            VALUES('j1','c1','старый вопрос','старый ответ','done')""",
        )


def _put_global(client, **over):
    body = {
        "provider_id": "p1",
        "model_id": "model-a",
        "thinking_level": "low",
        "use_memory": False,
        "use_history": True,
    }
    body.update(over)
    return client.put("/api/settings/chat-defaults", json=body)


def _put_override(client, **over):
    values = {
        "provider_id": "p1",
        "model_id": "model-a",
        "thinking_level": "high",
        "use_memory": False,
        "use_history": True,
    }
    values.update(over)
    return client.put(
        "/api/settings/chats/c1", json={"overrides": True, "values": values}
    )


def _context(client):
    r = client.get("/api/settings/chats/c1/context")
    assert r.status_code == 200, r.text
    return r.json()


def test_forced_global_1000k_and_custom(app_ctx):
    _main, client = app_ctx
    _seed(_main)
    # Forced 1000000 against the 128000 catalog window.
    r = _put_global(client, context_cap=1000000, context_cap_forced=True)
    assert r.status_code == 200, r.text
    assert r.json()["context_cap"] == 1000000
    assert r.json()["context_cap_forced"] is True
    defaults = client.get("/api/settings/chat-defaults").json()
    assert defaults["context_cap"] == 1000000
    assert defaults["context_cap_forced"] is True
    data = _context(client)
    assert data["model"]["context_window"] == 128000
    assert data["settings"]["context_cap"] == 1000000
    assert data["settings"]["context_cap_forced"] is True
    assert data["settings"]["context_cap_source"] == "global"
    assert data["settings"]["sources"]["context_cap"] == "global"
    assert data["budget"]["effective_cap"] == 1000000
    assert data["budget"]["explicit_cap"] is True
    assert data["context_cap_forced"] is True
    assert data["forced_over_window"] is True
    assert data["settings"]["forced_over_window"] is True
    assert data["budget"]["forced_over_window"] is True
    # Old client omitting both fields must not erase the pair.
    r = _put_global(client)
    assert r.status_code == 200, r.text
    defaults = client.get("/api/settings/chat-defaults").json()
    assert defaults["context_cap"] == 1000000
    assert defaults["context_cap_forced"] is True
    # Custom forced value.
    r = _put_global(client, context_cap=777000, context_cap_forced=True)
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["settings"]["context_cap"] == 777000
    assert data["budget"]["effective_cap"] == 777000
    assert data["forced_over_window"] is True
    # Custom value without forced is rejected, stored pair unchanged.
    r = _put_global(client, context_cap=777001, context_cap_forced=False)
    assert r.status_code == 422
    # Out-of-range forced values and bad types are rejected.
    assert _put_global(client, context_cap=1023, context_cap_forced=True).status_code == 422
    assert _put_global(client, context_cap=10000001, context_cap_forced=True).status_code == 422
    assert _put_global(client, context_cap=64000, context_cap_forced="yes").status_code == 422
    assert _put_global(client, context_cap=64000.0, context_cap_forced=False).status_code == 422
    assert _put_global(client, context_cap=True, context_cap_forced=True).status_code == 422
    defaults = client.get("/api/settings/chat-defaults").json()
    assert defaults["context_cap"] == 777000
    assert defaults["context_cap_forced"] is True
    # Clearing the cap resets forced.
    r = _put_global(client, context_cap=None, context_cap_forced=True)
    assert r.status_code == 200, r.text
    defaults = client.get("/api/settings/chat-defaults").json()
    assert defaults["context_cap"] is None
    assert defaults["context_cap_forced"] is False
    data = _context(client)
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["context_cap_forced"] is False
    assert data["forced_over_window"] is False
    assert data["budget"]["effective_cap"] == 128000


def test_forced_inheritance_and_override(app_ctx):
    _main, client = app_ctx
    _seed(_main)
    assert _put_global(
        client, context_cap=1000000, context_cap_forced=True
    ).status_code == 200
    # Inherited global -> chat, forced flag included.
    data = _context(client)
    assert data["settings"]["context_cap"] == 1000000
    assert data["settings"]["context_cap_forced"] is True
    assert data["settings"]["sources"]["context_cap"] == "global"
    # Override row with NULL cap inherits the global pair as a whole.
    r = _put_override(client, context_cap=None)
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["settings"]["context_cap"] == 1000000
    assert data["settings"]["context_cap_forced"] is True
    assert data["settings"]["sources"]["context_cap"] == "global"
    # Per-chat forced custom cap wins over the global pair.
    r = _put_override(client, context_cap=777000, context_cap_forced=True)
    assert r.status_code == 200, r.text
    assert r.json()["context_cap_forced"] is True
    data = _context(client)
    assert data["settings"]["context_cap"] == 777000
    assert data["settings"]["context_cap_forced"] is True
    assert data["settings"]["sources"]["context_cap"] == "override"
    assert data["budget"]["effective_cap"] == 777000
    assert data["forced_over_window"] is True
    settings = client.get("/api/settings/chats/c1").json()
    assert settings["values"]["context_cap"] == 777000
    assert settings["values"]["context_cap_forced"] is True
    assert settings["global"]["context_cap"] == 1000000
    assert settings["global"]["context_cap_forced"] is True
    # Old client omitting both fields keeps the override pair.
    r = _put_override(client)
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["settings"]["context_cap"] == 777000
    assert data["settings"]["context_cap_forced"] is True
    # Custom per-chat cap without forced is rejected.
    r = _put_override(client, context_cap=777001, context_cap_forced=False)
    assert r.status_code == 422
    # Explicit Auto (0) blocks the global cap and resets forced,
    # even if the payload still carries forced=true.
    r = _put_override(client, context_cap=0, context_cap_forced=True)
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["context_cap_forced"] is False
    assert data["settings"]["sources"]["context_cap"] == "override"
    assert data["budget"]["effective_cap"] == 128000
    assert data["forced_over_window"] is False
    # Unforced preset override behaves exactly as before.
    r = _put_override(client, context_cap=256000, context_cap_forced=False)
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["settings"]["context_cap"] == 256000
    assert data["settings"]["context_cap_forced"] is False
    assert data["budget"]["effective_cap"] == 128000
    assert data["forced_over_window"] is False
    # Removing the override returns to the forced global pair.
    r = client.put("/api/settings/chats/c1", json={"overrides": False})
    assert r.status_code == 200
    data = _context(client)
    assert data["settings"]["context_cap"] == 1000000
    assert data["settings"]["context_cap_forced"] is True
    assert data["budget"]["effective_cap"] == 1000000


def test_forced_unknown_window_indicator(app_ctx):
    _main, client = app_ctx
    _seed(_main)
    # model-b has no catalog window: forced cap stands, warning on.
    r = _put_global(
        client,
        model_id="model-b",
        context_cap=777000,
        context_cap_forced=True,
    )
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["model"]["context_window"] is None
    assert data["settings"]["context_cap"] == 777000
    assert data["settings"]["context_cap_forced"] is True
    assert data["budget"]["effective_cap"] == 777000
    assert data["forced_over_window"] is True
    # Unforced preset with unknown window: cap stands (old behaviour),
    # but no forced warning.
    r = _put_global(
        client, model_id="model-b", context_cap=64000, context_cap_forced=False
    )
    assert r.status_code == 200, r.text
    data = _context(client)
    assert data["budget"]["effective_cap"] == 64000
    assert data["context_cap_forced"] is False
    assert data["forced_over_window"] is False


def test_legacy_rows_resolve_unforced(app_ctx):
    main_module, client = app_ctx
    _seed(main_module)
    assert _put_global(
        client, context_cap=64000, context_cap_forced=False
    ).status_code == 200
    # Hand-edited custom cap without forced: ignored, auto, no crash.
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "UPDATE global_chat_defaults SET context_cap=777000,"
            " context_cap_forced=false WHERE id=1",
        )
    data = _context(client)
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["context_cap_forced"] is False
    assert data["settings"]["sources"]["context_cap"] == "auto"
    # Hand-edited forced cap outside the allowed range: also auto.
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "UPDATE global_chat_defaults SET context_cap=500,"
            " context_cap_forced=true WHERE id=1",
        )
    data = _context(client)
    assert data["settings"]["context_cap"] is None
    assert data["settings"]["context_cap_forced"] is False
    # Legacy NULL forced (pre-migration row shape) reads as false.
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "ALTER TABLE global_chat_defaults"
            " ALTER COLUMN context_cap_forced DROP NOT NULL",
        )
        main_module.q(
            c,
            "UPDATE global_chat_defaults SET context_cap=64000,"
            " context_cap_forced=NULL WHERE id=1",
        )
    data = _context(client)
    assert data["settings"]["context_cap"] == 64000
    assert data["settings"]["context_cap_forced"] is False
    assert data["budget"]["effective_cap"] == 64000
    # Minimal schema without the forced column at all still resolves.
    with main_module.db.begin() as c:
        main_module.q(
            c, "ALTER TABLE global_chat_defaults DROP COLUMN context_cap_forced"
        )
        main_module.q(
            c, "ALTER TABLE chat_setting_overrides DROP COLUMN context_cap_forced"
        )
    data = _context(client)
    assert data["settings"]["context_cap"] == 64000
    assert data["settings"]["context_cap_forced"] is False


def test_snapshot_and_trim_use_forced_budget(app_ctx):
    main_module, client = app_ctx
    _seed(main_module)
    # Instructions alone (~133K estimated tokens) exceed the unforced
    # input budget for a 128K window but fit the forced 1000K budget,
    # so history survival shows which budget the trim really used.
    with main_module.db.begin() as c:
        main_module.q(
            c,
            "UPDATE chats SET instructions=repeat('x',400000) WHERE id='c1'",
        )
    assert _put_global(
        client, context_cap=1000000, context_cap_forced=True
    ).status_code == 200
    data = _context(client)
    assert data["budget"]["effective_cap"] == 1000000
    assert data["estimate"]["history_jobs"] == 1
    with main_module.db.begin() as c:
        forced_job = main_module.enqueue(c, "c1", "первый новый вопрос")
    # Live settings flip to the same cap unforced: indicator trim now
    # drops history, but the queued job's snapshot must not move.
    assert _put_global(
        client, context_cap=1000000, context_cap_forced=False
    ).status_code == 200
    data = _context(client)
    assert data["budget"]["effective_cap"] == 128000
    assert data["estimate"]["history_jobs"] == 0
    with main_module.db.connect() as c:
        snap = c.execute(
            text("SELECT ai_snapshot FROM jobs WHERE id=:i"), {"i": forced_job}
        ).scalar()
    if isinstance(snap, str):
        snap = json.loads(snap)
    assert snap["chat"]["context_cap"] == 1000000
    assert snap["chat"]["context_cap_forced"] is True

    seen = []

    def fake_generate(db, chat_id, messages, **kwargs):
        seen.append([dict(m_) for m_ in messages])
        return "ok"

    with patch.object(m, "generate", fake_generate):
        main_module.execute.run(forced_job)
    contents = [msg["content"] for msg in seen[-1]]
    assert "старый вопрос" in contents  # forced budget kept history
    with main_module.db.connect() as c:
        status = c.execute(
            text("SELECT status FROM jobs WHERE id=:i"), {"i": forced_job}
        ).scalar()
    assert status == "done"

    # Legacy snapshot without context_cap_forced means not forced:
    # the same 1000000 cap is clamped to the 128000 window and the
    # history is trimmed away under the huge instructions.
    with main_module.db.begin() as c:
        legacy_job = main_module.enqueue(c, "c1", "второй новый вопрос")
        snap = c.execute(
            text("SELECT ai_snapshot FROM jobs WHERE id=:i"), {"i": legacy_job}
        ).scalar()
        if isinstance(snap, str):
            snap = json.loads(snap)
        del snap["chat"]["context_cap_forced"]
        main_module.q(
            c,
            "UPDATE jobs SET ai_snapshot=CAST(:s AS jsonb) WHERE id=:i",
            s=json.dumps(snap, ensure_ascii=False),
            i=legacy_job,
        )
    with patch.object(m, "generate", fake_generate):
        main_module.execute.run(legacy_job)
    contents = [msg["content"] for msg in seen[-1]]
    assert "старый вопрос" not in contents
    assert "первый новый вопрос" not in contents
    assert any("второй новый вопрос" in text_ for text_ in contents)

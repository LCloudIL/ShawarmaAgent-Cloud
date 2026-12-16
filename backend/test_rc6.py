"""Comprehensive RC6 backend test suite covering all 15 iOS-parity features."""

from __future__ import annotations

import hashlib
import io
import json
import os
import struct
import sys
import zipfile
from pathlib import Path

import httpx
import pgserver
import pytest
import tempfile
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ask_cards
import backup_center
import env_vars
import helper_model
import library
import mcp_hub
import model_groups
import models_ui
import passkeys
import provider
import provider_vault
import session_context
import soul
import streaming
import usage_stats
import voice


@pytest.fixture(scope="module")
def pg_engine():
    tmp = tempfile.TemporaryDirectory()
    pg = pgserver.get_server(tmp.name + "/pg")
    eng = create_engine(pg.get_uri().replace("postgresql://", "postgresql+psycopg://"))
    yield eng
    eng.dispose()
    pg.cleanup()
    tmp.cleanup()


def _setup_app(engine, monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "x" * 40)
    monkeypatch.setenv("DOMAIN", "example.com")
    with engine.begin() as c:
        c.execute(text("CREATE TABLE IF NOT EXISTS chats(id text primary key,title text not null, updated timestamptz default now(), use_memory boolean not null default true, use_history boolean not null default true, instructions text default '')"))
        c.execute(text("CREATE TABLE IF NOT EXISTS jobs(seq bigserial primary key,id text unique not null,chat_id text not null references chats,prompt text not null,status text not null default 'queued',result text,created_at timestamptz default now(),sent timestamptz,started timestamptz,phase text)"))
        for mod in (
            library,
            provider_vault,
            model_groups,
            models_ui,
            helper_model,
            mcp_hub,
            streaming,
            ask_cards,
            voice,
            soul,
            env_vars,
            session_context,
            usage_stats,
            backup_center,
            passkeys,
        ):
            mod.init(c)
        c.execute(text("DELETE FROM passkeys"))
        c.execute(text("DELETE FROM backup_snapshots"))
        c.execute(text("DELETE FROM user_env_vars"))
        c.execute(text("DELETE FROM mcp_servers"))
        c.execute(text("DELETE FROM model_groups"))
        c.execute(text("DELETE FROM ask_cards"))
        c.execute(text("DELETE FROM memory_events"))
        c.execute(text("DELETE FROM jobs WHERE chat_id LIKE 'rc6_%'"))
        c.execute(text("DELETE FROM chats WHERE id LIKE 'rc6_%'"))
        c.execute(text("INSERT INTO chats(id,title) VALUES('rc6_chat','New chat')"))

    app = FastAPI()

    def owner():
        return "owner_sid"

    sessions = []

    def fake_issue(req, resp, remember=True):
        sessions.append(remember)
        resp.set_cookie("__Host-shawarma", "ok")

    for mod in (
        library,
        provider_vault,
        model_groups,
        models_ui,
        helper_model,
        mcp_hub,
        streaming,
        ask_cards,
        voice,
        soul,
        env_vars,
        session_context,
        usage_stats,
        backup_center,
    ):
        mod.install(app, engine, owner)
    passkeys.install(app, engine, owner, cache=None, issue_session=fake_issue)
    return TestClient(app), engine, sessions


def test_thinking_levels_and_extraction():
    ep, body = provider._request(
        "anthropic",
        "claude-sonnet-4-6",
        [{"role": "user", "content": "Hello"}],
        thinking_level="medium",
    )
    assert ep == "/messages"
    assert body["thinking"] == {"type": "enabled", "budget_tokens": 8192}
    assert body["max_tokens"] > 8192

    _, gbody = provider._request(
        "gemini",
        "gemini-2.5-flash",
        [{"role": "user", "content": "Hello"}],
        thinking_level="high",
    )
    assert gbody["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 12288

    _, obody = provider._request(
        "openai_chat",
        "o3-mini",
        [{"role": "user", "content": "Hello"}],
        thinking_level="low",
    )
    assert obody["reasoning_effort"] == "low"

    # Parse Anthropic thinking block
    t = provider._thinking(
        "anthropic",
        {"content": [{"type": "thinking", "thinking": "Step 1"}, {"type": "text", "text": "Reply"}]},
    )
    assert t == "Step 1"
    # Parse inline <think>
    clean, think = provider._split_inline_think("<think>Analysis</think>\nDone!")
    assert clean == "Done!"
    assert think == "Analysis"


def test_tool_loop_detector():
    det = streaming.ToolLoopDetector(max_same=3)
    assert det.record("calculate", {"expr": "1+1"})[0] is False
    assert det.record("calculate", {"expr": "1+1"})[0] is False
    tripped, reason = det.record("calculate", {"expr": "1+1"})
    assert tripped is True and "loop" in reason.lower()

    det2 = streaming.ToolLoopDetector(max_same=5)
    assert det2.record("a", {"x": 1})[0] is False
    assert det2.record("b", {"x": 2})[0] is False
    assert det2.record("a", {"x": 1})[0] is False
    tripped2, reason2 = det2.record("b", {"x": 2})
    assert tripped2 is True and "alternating" in reason2.lower()


def test_model_groups_fallback_and_vision(pg_engine, monkeypatch):
    client, engine, _ = _setup_app(pg_engine, monkeypatch)
    # Create two vault providers via HTTP API
    r1 = client.post(
        "/api/providers",
        json={
            "name": "Text Only",
            "kind": "openai",
            "base_url": "https://api.deepseek.com",
            "model": "deepseek-chat",
            "api_key": "sk-test-1111111111",
        },
    )
    assert r1.status_code in (200, 201), r1.text
    j1 = r1.json()
    p1 = (j1.get("provider") or j1.get("connection") or j1)["id"]
    r2 = client.post(
        "/api/providers",
        json={
            "name": "Vision Backup",
            "kind": "openai",
            "base_url": "https://api.openai.com",
            "model": "gpt-4o",
            "api_key": "sk-test-2222222222",
        },
    )
    assert r2.status_code in (200, 201), r2.text
    j2 = r2.json()
    p2 = (j2.get("provider") or j2.get("connection") or j2)["id"]

    r = client.post(
        "/api/model-groups",
        json={
            "name": "Main group",
            "members": [
                {"provider_id": p1, "model": "deepseek-chat"},
                {"provider_id": p2, "model": "gpt-4o"},
            ],
            "vision_fallback": True,
        },
    )
    assert r.status_code == 200
    gid = r.json()["group"]["id"]

    # 1. VisionGroupResolver picks gpt-4o first when image is present
    called_models = []

    def fake_gen(conn, msgs, *, model=None, **kw):
        called_models.append(model)
        return provider.Reply("I see the photo!", (10, 5))

    monkeypatch.setattr(provider, "generate_connection", fake_gen)
    reply, info = model_groups.generate_for_group(
        engine, gid, [{"role": "user", "content": "What is in the photo?", "image": "abc"}]
    )
    assert str(reply) == "I see the photo!"
    assert called_models == ["gpt-4o"]
    assert info["vision_rerouted"] is True

    # 2. Automatic fallback on first provider error
    called_models.clear()

    def fake_gen_fail_first(conn, msgs, *, model=None, **kw):
        called_models.append(model)
        if model == "deepseek-chat":
            raise provider.ProviderError("HTTP 429 rate limit")
        return provider.Reply("The fallback worked!", (12, 8))

    monkeypatch.setattr(provider, "generate_connection", fake_gen_fail_first)
    reply2, info2 = model_groups.generate_for_group(
        engine, gid, [{"role": "user", "content": "Hello"}]
    )
    assert str(reply2) == "The fallback worked!"
    assert called_models == ["deepseek-chat", "gpt-4o"]
    assert info2["fallback_used"] is True


def test_mcp_hub_json_import_discover_and_per_chat(pg_engine, monkeypatch):
    client, engine, _ = _setup_app(pg_engine, monkeypatch)
    monkeypatch.setattr(
        mcp_hub.socket,
        "getaddrinfo",
        lambda host, port, **kw: [(2, 1, 6, "", ("93.184.216.34", 443))],
    )
    raw = json.dumps(
        {
            "mcpServers": {
                "docs": {
                    "url": "https://mcp.example.com/v1",
                    "headers": {"Authorization": "Bearer secret-mcp-token-12345"},
                }
            }
        }
    )
    r = client.post("/api/mcp/import-json", json={"raw_json": raw})
    assert r.status_code == 200
    srv = r.json()["servers"][0]
    assert srv["name"] == "docs"
    assert "secret-mcp-token-12345" not in json.dumps(srv)

    monkeypatch.setattr(
        mcp_hub,
        "rpc_call",
        lambda url, hdrs, method, params: {
            "tools": [
                {
                    "name": "search_docs",
                    "description": "Search docs",
                    "inputSchema": {"type": "object", "properties": {"q": {"type": "string"}}},
                    "annotations": {"readOnlyHint": True},
                }
            ]
        },
    )
    d = client.post(f"/api/mcp/servers/{srv['id']}/discover")
    assert d.status_code == 200
    assert d.json()["server"]["tool_count"] == 1

    # Disable for rc6_chat
    t = client.put("/api/chats/rc6_chat/mcp", json={"enabled_ids": []})
    assert t.status_code == 200
    assert t.json()["servers"][0]["chat_enabled"] is False
    with engine.connect() as c:
        desc, _ = mcp_hub.chat_tools_catalog(c, "rc6_chat")
        assert desc == {}

    # Enable for rc6_chat
    client.put("/api/chats/rc6_chat/mcp", json={"enabled_ids": [srv["id"]]})
    with engine.connect() as c:
        desc, routing = mcp_hub.chat_tools_catalog(c, "rc6_chat")
        assert len(desc) == 1 and len(routing) == 1


def test_helper_soul_env_skills_askcards_usage_backup(pg_engine, monkeypatch):
    client, engine, _ = _setup_app(pg_engine, monkeypatch)
    monkeypatch.setattr(
        helper_model, "run_helper", lambda db, msgs, **kw: "Compacted conversation summary"
    )

    # 1. Helper settings + assist + compaction
    assert client.put(
        "/api/helper/settings",
        json={"provider_id": "", "model": "gpt-4o-mini", "auto_title": True, "auto_compact": True, "compact_threshold": 12},
    ).status_code == 200
    assert client.post("/api/helper/assist", json={"text": "hello world", "action": "shorter"}).json()["result"] == "Compacted conversation summary"

    with engine.begin() as c:
        for k in range(3):
            c.execute(
                text("INSERT INTO jobs(id,chat_id,prompt,status,result) VALUES(:id,'rc6_chat',:p,'done',:r)"),
                {"id": f"rc6_j{k}", "p": f"Question {k}", "r": f"Reply {k}"},
            )
    comp = client.post("/api/chats/rc6_chat/compact")
    assert comp.status_code == 200
    assert comp.json()["summary"] == "Compacted conversation summary"

    # 2. Soul
    s = client.put(
        "/api/soul",
        json={
            "enabled": True,
            "preset": "friendly",
            "name": "ShawarmaBro",
            "persona": "Assistant",
            "tone": "Informal",
            "rules": "No fluff",
            "language": "English",
        },
    )
    assert s.status_code == 200
    assert "ShawarmaBro" in s.json()["preview"]

    # 3. Env Vars + .env preview + import + redaction
    prev = client.post(
        "/api/env-vars/preview-import",
        json={"raw_text": "MY_API_KEY=supersecret999\nPATH=/bad\n"},
    )
    assert prev.status_code == 200
    statuses = {x["key"]: x["status"] for x in prev.json()["items"]}
    assert statuses["MY_API_KEY"] == "new"
    assert statuses["PATH"] == "invalid"

    imp = client.post(
        "/api/env-vars/import",
        json={"raw_text": "MY_API_KEY=supersecret999\nPATH=/bad\n"},
    )
    assert imp.json()["added"] == 1
    assert "supersecret999" not in json.dumps(imp.json())
    with engine.connect() as c:
        assert env_vars.redact_secrets(c, "token=supersecret999!") == "token=[redacted]!"

    # 4. SKILL.md import (MD + ZIP) + per-chat context + MemoryWriteRevoker
    skill_md = "---\nname: Docker Helper\ndescription: Helps with compose\ntriggers:\n  - docker\n---\nAlways check logs first."
    r_md = client.post("/api/skills/import-md", json={"content": skill_md, "scope": "global"})
    assert r_md.status_code == 200
    eid = r_md.json()["entries"][0]["id"]

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("my-skill/SKILL.md", "---\nname: Zip Skill\n---\nBody from zip")
    r_zip = client.post(
        "/api/skills/import-zip",
        files={"file": ("skills.zip", buf.getvalue(), "application/zip")},
    )
    assert r_zip.status_code == 200 and r_zip.json()["imported"] == 1

    # Toggle skill off for rc6_chat
    assert client.put("/api/chats/rc6_chat/context", json={"overrides": {eid: False}}).status_code == 200
    with engine.connect() as c:
        ctx = library.context(c, "rc6_chat", "docker compose")
        assert "Docker Helper" not in ctx

    # MemoryWriteRevoker
    ev = client.post(
        "/api/memory/events",
        json={"chat_id": "rc6_chat", "title": "City", "body": "I live in Kyiv"},
    ).json()["event"]
    rev = client.post(f"/api/memory/events/{ev['id']}/revert")
    assert rev.status_code == 200 and rev.json()["reverted"] is True

    # 5. Ask Cards extraction + answering
    with engine.begin() as c:
        cleaned, cards = ask_cards.extract_and_store(
            c,
            "rc6_chat",
            "rc6_j0",
            'Let us clarify:\n```ask-card\n{"question":"Which format?","options":["PDF","Markdown"]}\n```',
        )
    assert len(cards) == 1
    ans = client.post(f"/api/ask-cards/{cards[0]['id']}/answer", json={"answer": "PDF"})
    assert ans.status_code == 200 and ans.json()["card"]["status"] == "answered"

    # 6. Usage stats (with cache savings)
    with engine.begin() as c:
        c.execute(
            text(
                """INSERT INTO model_usage(chat_id,profile,provider,model,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens,input_rate,output_rate,cost)
                VALUES('rc6_chat','default','anthropic','claude-sonnet-4-6',10000,500,2000,8000,3,15,0.05)"""
            )
        )
    st = client.get("/api/usage/stats?days=30")
    assert st.status_code == 200
    assert st.json()["summary"]["cache_read_tokens"] >= 8000
    assert st.json()["summary"]["cache_saved_usd"] > 0

    # 7. Backup Center create -> download -> restore
    bk = client.post("/api/backups/create", json={"label": "RC6 test", "categories": ["soul", "memory", "skills"]})
    assert bk.status_code == 200
    bid = bk.json()["backup"]["id"]
    dl = client.get(f"/api/backups/{bid}/download")
    assert dl.status_code == 200 and "shawarma-rc6-backup" in dl.text
    rs = client.post(f"/api/backups/{bid}/restore")
    assert rs.status_code == 200 and rs.json()["ok"] is True


def test_voice_config_and_mock_asr_tts(pg_engine, monkeypatch):
    client, _, _ = _setup_app(pg_engine, monkeypatch)
    r = client.put(
        "/api/voice/config",
        json={
            "asr_provider": "openai",
            "asr_model": "whisper-1",
            "asr_api_key": "sk-fake-fixture-07-not-a-real-key",
            "tts_provider": "openai",
            "tts_model": "gpt-4o-mini-tts",
            "tts_voice": "alloy",
            "tts_api_key": "sk-fake-fixture-08-not-a-real-key",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["asr_has_key"] is True
    assert "sk-fake-fixture-07-not-a-real-key" not in json.dumps(body)

    class _FakeResp:
        status_code = 200
        headers = {"content-type": "audio/mpeg"}
        content = b"ID3-FAKE-MP3"

        def raise_for_status(self):
            pass

        def json(self):
            return {"text": "Hello, shawarma!"}

    monkeypatch.setattr(httpx, "post", lambda *a, **kw: _FakeResp())
    tr = client.post(
        "/api/voice/transcribe",
        files={"file": ("clip.webm", b"WEBM", "audio/webm")},
    )
    assert tr.status_code == 200 and tr.json()["text"] == "Hello, shawarma!"
    sp = client.post("/api/voice/speak", json={"text": "Done!"})
    assert sp.status_code == 200 and sp.content == b"ID3-FAKE-MP3"


def test_webauthn_passkeys_es256_register_login_and_replay(pg_engine, monkeypatch):
    client, _, sessions = _setup_app(pg_engine, monkeypatch)
    origin = "https://example.com"
    headers = {"origin": origin, "host": "example.com"}

    assert client.get("/api/auth/passkeys/available").json()["available"] is False

    # Generate real P-256 keypair (simulating iPhone Secure Enclave Face ID)
    priv = ec.generate_private_key(ec.SECP256R1())
    pub_der = priv.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    opt = client.post("/api/auth/passkeys/register/options", headers=headers).json()
    cd_reg = json.dumps(
        {"type": "webauthn.create", "challenge": opt["challenge"], "origin": origin}
    ).encode()
    cred_id = passkeys.b64u_encode(b"iphone-faceid-cred-1")

    reg = client.post(
        "/api/auth/passkeys/register/verify",
        headers=headers,
        json={
            "name": "My iPhone Face ID",
            "credential_id": cred_id,
            "client_data_json": passkeys.b64u_encode(cd_reg),
            "public_key_spki": passkeys.b64u_encode(pub_der),
            "alg": -7,
        },
    )
    assert reg.status_code == 200
    assert client.get("/api/auth/passkeys/available").json()["available"] is True

    # Perform real WebAuthn assertion login
    lopt = client.post("/api/auth/passkeys/login/options", headers=headers).json()
    cd_auth = json.dumps(
        {"type": "webauthn.get", "challenge": lopt["challenge"], "origin": origin}
    ).encode()
    rp_hash = hashlib.sha256(b"example.com").digest()
    auth_data = rp_hash + bytes([0x05]) + struct.pack("!I", 1)  # UP + UV, sign_count=1
    sig = priv.sign(auth_data + hashlib.sha256(cd_auth).digest(), ec.ECDSA(hashes.SHA256()))

    login = client.post(
        "/api/auth/passkeys/login/verify",
        headers=headers,
        json={
            "credential_id": cred_id,
            "client_data_json": passkeys.b64u_encode(cd_auth),
            "authenticator_data": passkeys.b64u_encode(auth_data),
            "signature": passkeys.b64u_encode(sig),
            "remember": True,
        },
    )
    assert login.status_code == 200
    assert len(sessions) == 1

    # Replay with stale sign_count=1 must fail
    lopt2 = client.post("/api/auth/passkeys/login/options", headers=headers).json()
    cd_auth2 = json.dumps(
        {"type": "webauthn.get", "challenge": lopt2["challenge"], "origin": origin}
    ).encode()
    sig2 = priv.sign(auth_data + hashlib.sha256(cd_auth2).digest(), ec.ECDSA(hashes.SHA256()))
    replay = client.post(
        "/api/auth/passkeys/login/verify",
        headers=headers,
        json={
            "credential_id": cred_id,
            "client_data_json": passkeys.b64u_encode(cd_auth2),
            "authenticator_data": passkeys.b64u_encode(auth_data),
            "signature": passkeys.b64u_encode(sig2),
        },
    )
    assert replay.status_code == 401

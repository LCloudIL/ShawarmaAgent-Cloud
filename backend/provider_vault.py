"""Owner-only encrypted AI provider & API key vault managed from the Web UI (RC5).

Supports 7 core cards (openai, anthropic, gemini, openrouter, xai, kimi, copilot)
plus official Meta Model API (muse), Cloud Providers & Local Servers templates,
API key and OAuth credentials (encrypted with AES-256-GCM + HKDF from SECRET_KEY),
and automatic model discovery (provider_models).
"""

import json
import os
import re
import time
from datetime import datetime, timezone
from typing import Literal, Optional
from urllib.parse import urlsplit
from uuid import uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import provider
else:
    import provider

CORE_KINDS = (
    "openai",
    "anthropic",
    "gemini",
    "openrouter",
    "xai",
    "kimi",
    "copilot",
)
KINDS = (*CORE_KINDS, "muse")
LEGACY_ALIASES = {
    "openai_compat": ("openai", True),
    "anthropic_compat": ("anthropic", True),
}

KIND_META = {
    "openai": {
        "label": "OpenAI / Совместимый API",
        "subtitle": "Chat Completions и Responses API, любые OpenAI-совместимые серверы",
        "protocol": "openai_chat",
        "default_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "auth_methods": ["api_key", "oauth"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": True,
    },
    "anthropic": {
        "label": "Anthropic / Anthropic-совместимый",
        "subtitle": "Claude Messages API с поддержкой Prompt Caching (cache_control)",
        "protocol": "anthropic",
        "default_url": "https://api.anthropic.com/v1",
        "default_model": "claude-sonnet-4-6",
        "auth_methods": ["api_key", "oauth"],
        "url_required": False,
        "supports_cache": True,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
    "gemini": {
        "label": "Gemini API",
        "subtitle": "Google AI Studio — generateContent и streamGenerateContent",
        "protocol": "gemini",
        "default_url": "https://generativelanguage.googleapis.com/v1beta",
        "default_model": "gemini-2.5-flash",
        "auth_methods": ["api_key"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
    "openrouter": {
        "label": "OpenRouter",
        "subtitle": "Единый шлюз к сотням моделей с роутингом и fallback",
        "protocol": "openai_chat",
        "default_url": "https://openrouter.ai/api/v1",
        "default_model": "openai/gpt-4o-mini",
        "auth_methods": ["api_key", "oauth"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
    "xai": {
        "label": "xAI Grok",
        "subtitle": "Официальный API xAI Grok (OpenAI-совместимый)",
        "protocol": "openai_chat",
        "default_url": "https://api.x.ai/v1",
        "default_model": "grok-3-mini",
        "auth_methods": ["api_key", "oauth"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
    "kimi": {
        "label": "Kimi Code",
        "subtitle": "Moonshot / Kimi Coding Plan (API-ключ или Device OAuth)",
        "protocol": "openai_chat",
        "default_url": "https://api.kimi.com/coding/v1",
        "default_model": "kimi-for-coding",
        "auth_methods": ["api_key", "oauth"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
    "copilot": {
        "label": "GitHub Copilot",
        "subtitle": "Вход через GitHub Device OAuth с автообновлением токена",
        "protocol": "copilot",
        "default_url": "https://api.githubcopilot.com",
        "default_model": "gpt-4o",
        "auth_methods": ["oauth"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": False,
        "supports_responses_api": False,
    },
    "muse": {
        "label": "Muse от Meta (Meta Model API)",
        "subtitle": "Официальный Meta Model API (muse-spark / wonder / ember)",
        "protocol": "muse",
        "default_url": "https://api.meta.ai/v1",
        "default_model": "muse-spark-1.3",
        "auth_methods": ["api_key"],
        "url_required": False,
        "supports_cache": False,
        "supports_custom_url": True,
        "supports_responses_api": False,
    },
}


def q(c, sql, **params):
    return c.execute(text(sql), params)


def _cipher() -> AESGCM:
    secret = os.environ.get("SECRET_KEY", "").strip()
    if len(secret) < 16:
        raise RuntimeError("SECRET_KEY is required for provider vault encryption.")
    raw = HKDF(
        algorithm=SHA256(),
        length=32,
        salt=b"shawarma-provider-vault-v1",
        info=b"api-key",
    ).derive(secret.encode("utf-8"))
    return AESGCM(raw)


def encrypt_key(conn_id: str, plaintext: str) -> bytes:
    nonce = os.urandom(12)
    ct = _cipher().encrypt(nonce, plaintext.encode("utf-8"), conn_id.encode("utf-8"))
    return nonce + ct


def decrypt_key(conn_id: str, blob: bytes) -> str:
    raw = bytes(blob)
    if len(raw) < 28:
        raise provider.ProviderError("Stored API key is corrupted.")
    try:
        return (
            _cipher()
            .decrypt(raw[:12], raw[12:], conn_id.encode("utf-8"))
            .decode("utf-8")
        )
    except Exception:
        raise provider.ProviderError(
            "Не удалось расшифровать сохранённый API-ключ. Проверьте SECRET_KEY."
        ) from None


def encrypt_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    import base64

    return base64.b64encode(encrypt_key("rc6-secret", plaintext)).decode("ascii")


def decrypt_secret(token: str) -> str:
    if not token:
        return ""
    import base64

    return decrypt_key("rc6-secret", base64.b64decode(token.encode("ascii")))


def mask_key(key: str) -> str:
    if not key:
        return "без ключа"
    if len(key) >= 10:
        return f"{key[:4]}…{key[-4:]}"
    return "••••"


def canonical_kind(kind: str) -> tuple[str, bool]:
    if kind in LEGACY_ALIASES:
        return LEGACY_ALIASES[kind]
    return kind, False


def normalize_url(kind: str, raw_url: str, *, allow_local: bool = False) -> str:
    url = (raw_url or "").strip()
    canon, legacy_custom = canonical_kind(kind)
    meta = KIND_META[canon]
    if not url:
        if legacy_custom or meta["url_required"]:
            raise ValueError("Укажите Base URL для кастомного API.")
        return ""
    if len(url) > 512 or any(ord(ch) < 33 for ch in url):
        raise ValueError("Некорректный Base URL (пробелы внутри URL запрещены).")
    for suffix in ("/chat/completions", "/responses", "/messages", "/models", "/"):
        while url.endswith(suffix) and len(url) > len(suffix) + 8:
            url = url[: -len(suffix)]
    parts = urlsplit(url)
    allowed_schemes = ("https", "http")
    if (
        parts.scheme not in allowed_schemes
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
    ):
        raise ValueError("Base URL должен быть корректным HTTP(S)-адресом без параметров.")
    return url


def init(c):
    q(
        c,
        """CREATE TABLE IF NOT EXISTS provider_connections (
        id text PRIMARY KEY,
        name text NOT NULL,
        kind text NOT NULL,
        base_url text NOT NULL DEFAULT '',
        model text NOT NULL,
        api_key_enc bytea NOT NULL,
        key_hint text NOT NULL DEFAULT '',
        prompt_cache boolean NOT NULL DEFAULT false,
        is_default boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
        )""",
    )
    for col_sql in (
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS auth_type text NOT NULL DEFAULT 'api_key'",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS append_v1 boolean NOT NULL DEFAULT true",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS api_format text NOT NULL DEFAULT 'chat'",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS custom_user_agent text NOT NULL DEFAULT ''",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS idle_timeout_seconds integer",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT ''",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT ''",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS template_id text NOT NULL DEFAULT ''",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS custom_url boolean NOT NULL DEFAULT false",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS oauth_refresh_enc bytea",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS oauth_expires_at timestamptz",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS oauth_manual boolean NOT NULL DEFAULT false",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS models_fetched_at timestamptz",
        "ALTER TABLE provider_connections ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT ''",
    ):
        q(c, col_sql)
    # Seamless RC4 -> RC5 migration preserving connection IDs so chat bindings stay intact.
    q(
        c,
        "UPDATE provider_connections SET kind='openai', custom_url=true WHERE kind='openai_compat'",
    )
    q(
        c,
        "UPDATE provider_connections SET kind='anthropic', custom_url=true WHERE kind='anthropic_compat'",
    )
    q(
        c,
        "CREATE INDEX IF NOT EXISTS provider_conn_default ON provider_connections(is_default)",
    )
    q(
        c,
        """CREATE TABLE IF NOT EXISTS provider_models (
        id text PRIMARY KEY,
        provider_id text NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
        model_id text NOT NULL,
        name text NOT NULL,
        owned_by text NOT NULL DEFAULT '',
        context_window integer,
        max_output integer,
        supports_reasoning boolean,
        input_modalities jsonb NOT NULL DEFAULT '["text"]',
        output_modalities jsonb NOT NULL DEFAULT '["text"]',
        is_chat boolean NOT NULL DEFAULT true,
        source text NOT NULL DEFAULT 'provider',
        hidden boolean NOT NULL DEFAULT false,
        fetched_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (provider_id, model_id)
        )""",
    )
    q(
        c,
        "CREATE INDEX IF NOT EXISTS provider_models_pid ON provider_models(provider_id, hidden, model_id)",
    )
    # Older installs used false/128K sentinels, which erase unknown metadata.
    # Must run after CREATE TABLE above: on a fresh DB the table does not
    # exist yet, and ALTER first would abort init with UndefinedTable.
    for col_sql in (
        "ALTER TABLE provider_models ALTER COLUMN context_window DROP NOT NULL",
        "ALTER TABLE provider_models ALTER COLUMN max_output DROP NOT NULL",
        "ALTER TABLE provider_models ALTER COLUMN supports_reasoning DROP NOT NULL",
    ):
        q(c, col_sql)


def _public_row(row) -> dict:
    m = row._mapping if hasattr(row, "_mapping") else row
    kind = m["kind"]
    api_format = m.get("api_format") or "chat"
    proto = KIND_META.get(kind, {}).get("protocol", kind)
    if kind == "openai" and api_format == "responses":
        proto = "openai_responses"
    exp = m.get("oauth_expires_at")
    return {
        "id": m["id"],
        "name": m["name"],
        "kind": kind,
        "protocol": proto,
        "auth_type": m.get("auth_type") or "api_key",
        "base_url": m["base_url"],
        "append_v1": bool(m.get("append_v1", True)),
        "api_format": api_format,
        "custom_user_agent": m.get("custom_user_agent") or "",
        "idle_timeout_seconds": m.get("idle_timeout_seconds"),
        "region": m.get("region") or "",
        "plan": m.get("plan") or "",
        "template_id": m.get("template_id") or "",
        "custom_url": bool(m.get("custom_url", False)),
        "model": m["model"],
        "key_hint": m["key_hint"],
        "key_set": True,
        "prompt_cache": bool(m["prompt_cache"]),
        "is_default": bool(m["is_default"]),
        "oauth_manual": bool(m.get("oauth_manual", False)),
        "oauth_expires_at": exp.isoformat() if hasattr(exp, "isoformat") else exp,
        "models_fetched_at": (
            m["models_fetched_at"].isoformat()
            if m.get("models_fetched_at") and hasattr(m["models_fetched_at"], "isoformat")
            else m.get("models_fetched_at")
        ),
        "last_error": m.get("last_error") or "",
        "created_at": m["created_at"].isoformat() if m.get("created_at") else None,
        "updated_at": m["updated_at"].isoformat() if m.get("updated_at") else None,
    }


def _decrypted_row(row) -> dict:
    m = row._mapping if hasattr(row, "_mapping") else row
    raw_enc = m["api_key_enc"]
    api_key = decrypt_key(m["id"], raw_enc) if raw_enc else ""
    ref_enc = m.get("oauth_refresh_enc")
    refresh_tok = decrypt_key(m["id"], ref_enc) if ref_enc else ""
    return {
        "id": m["id"],
        "name": m["name"],
        "kind": m["kind"],
        "auth_type": m.get("auth_type") or "api_key",
        "base_url": m["base_url"],
        "append_v1": bool(m.get("append_v1", True)),
        "api_format": m.get("api_format") or "chat",
        "custom_user_agent": m.get("custom_user_agent") or "",
        "idle_timeout_seconds": m.get("idle_timeout_seconds"),
        "region": m.get("region") or "",
        "plan": m.get("plan") or "",
        "template_id": m.get("template_id") or "",
        "custom_url": bool(m.get("custom_url", False)),
        "model": m["model"],
        "api_key": api_key,
        "oauth_refresh_token": refresh_tok,
        "oauth_expires_at": m.get("oauth_expires_at"),
        "oauth_manual": bool(m.get("oauth_manual", False)),
        "prompt_cache": bool(m["prompt_cache"]),
        "is_default": bool(m["is_default"]),
    }


def list_public(c) -> list[dict]:
    rows = q(
        c,
        "SELECT * FROM provider_connections ORDER BY is_default DESC, created_at ASC",
    ).all()
    return [_public_row(r) for r in rows]


def get_public(c, conn_id: str) -> Optional[dict]:
    row = q(
        c, "SELECT * FROM provider_connections WHERE id=:id", id=conn_id
    ).first()
    return _public_row(row) if row else None


def get_decrypted(c, conn_id: str) -> Optional[dict]:
    row = q(
        c,
        "SELECT * FROM provider_connections WHERE id=:id",
        id=conn_id,
    ).first()
    return _decrypted_row(row) if row else None


def get_default(c) -> Optional[dict]:
    row = q(
        c,
        "SELECT * FROM provider_connections ORDER BY is_default DESC, updated_at DESC LIMIT 1",
    ).first()
    return _decrypted_row(row) if row else None


def get_default_public(c) -> Optional[dict]:
    row = q(
        c,
        "SELECT * FROM provider_connections ORDER BY is_default DESC, updated_at DESC LIMIT 1",
    ).first()
    return _public_row(row) if row else None


def vault_sources(c) -> dict[str, dict]:
    """Return { 'vault:<id>': { kind, protocol, name, model, prompt_cache } }."""
    out = {}
    for row in q(
        c,
        "SELECT id,name,kind,api_format,model,prompt_cache FROM provider_connections ORDER BY is_default DESC, name ASC",
    ).all():
        meta = KIND_META.get(row.kind, {})
        proto = meta.get("protocol", row.kind)
        if row.kind == "openai" and (row.api_format or "chat") == "responses":
            proto = "openai_responses"
        out["vault:" + row.id] = {
            "id": row.id,
            "name": row.name,
            "kind": row.kind,
            "protocol": proto,
            "model": row.model,
            "prompt_cache": bool(row.prompt_cache),
        }
    return out


def _public_model(row) -> dict:
    m = row._mapping if hasattr(row, "_mapping") else row
    return {
        "id": m["id"],
        "provider_id": m["provider_id"],
        "model_id": m["model_id"],
        "name": m["name"],
        "owned_by": m["owned_by"],
        "context_window": m["context_window"],
        "max_output": m["max_output"],
        # Unknown stays unknown: None must not collapse to False.
        "supports_reasoning": (
            None if m["supports_reasoning"] is None else bool(m["supports_reasoning"])
        ),
        "input": list(m["input_modalities"] or ["text"]),
        "output": list(m["output_modalities"] or ["text"]),
        "is_chat": bool(m["is_chat"]),
        "source": m["source"],
        "hidden": bool(m["hidden"]),
        "fetched_at": m["fetched_at"].isoformat() if m.get("fetched_at") else None,
    }


def list_provider_models(c, provider_id: str) -> list[dict]:
    rows = q(
        c,
        "SELECT * FROM provider_models WHERE provider_id=:pid ORDER BY hidden ASC, is_chat DESC, owned_by ASC, model_id ASC",
        pid=provider_id,
    ).all()
    return [_public_model(r) for r in rows]


def save_discovered_models(c, provider_id: str, discovered: list[dict]) -> list[dict]:
    """Upsert provider-fetched models; never delete manual models; hide vanished provider models."""
    now_ids = set()
    for item in discovered:
        mid = item["id"]
        now_ids.add(mid)
        existing = q(
            c,
            "SELECT id, source FROM provider_models WHERE provider_id=:pid AND model_id=:mid",
            pid=provider_id,
            mid=mid,
        ).first()
        if existing:
            if existing.source == "manual":
                continue
            q(
                c,
                """UPDATE provider_models
                SET name=:name, owned_by=:owned, context_window=:ctx, max_output=:mo,
                    supports_reasoning=:sr, input_modalities=CAST(:inp AS jsonb),
                    output_modalities=CAST(:out AS jsonb), is_chat=:chat,
                    hidden=false, fetched_at=now()
                WHERE id=:id""",
                id=existing.id,
                name=item["name"][:160],
                owned=item.get("owned_by", "")[:80],
                ctx=(int(item["context_window"]) if item.get("context_window") is not None else None),
                mo=(int(item["max_output"]) if item.get("max_output") is not None else None),
                sr=item.get("supports_reasoning"),
                inp=json.dumps(item.get("input") or ["text"]),
                out=json.dumps(item.get("output") or ["text"]),
                chat=bool(item.get("is_chat", True)),
            )
        else:
            q(
                c,
                """INSERT INTO provider_models
                (id,provider_id,model_id,name,owned_by,context_window,max_output,
                 supports_reasoning,input_modalities,output_modalities,is_chat,source,hidden,fetched_at)
                VALUES(:id,:pid,:mid,:name,:owned,:ctx,:mo,:sr,CAST(:inp AS jsonb),CAST(:out AS jsonb),:chat,'provider',false,now())""",
                id=uuid4().hex,
                pid=provider_id,
                mid=mid[:160],
                name=item["name"][:160],
                owned=item.get("owned_by", "")[:80],
                ctx=(int(item["context_window"]) if item.get("context_window") is not None else None),
                mo=(int(item["max_output"]) if item.get("max_output") is not None else None),
                sr=item.get("supports_reasoning"),
                inp=json.dumps(item.get("input") or ["text"]),
                out=json.dumps(item.get("output") or ["text"]),
                chat=bool(item.get("is_chat", True)),
            )
    # Hide provider-sourced models that disappeared from upstream; never touch manual entries.
    existing_provider = q(
        c,
        "SELECT id, model_id FROM provider_models WHERE provider_id=:pid AND source='provider'",
        pid=provider_id,
    ).all()
    for row in existing_provider:
        if row.model_id not in now_ids:
            q(c, "UPDATE provider_models SET hidden=true WHERE id=:id", id=row.id)
    q(
        c,
        "UPDATE provider_connections SET models_fetched_at=now(), last_error='' WHERE id=:pid",
        pid=provider_id,
    )
    return list_provider_models(c, provider_id)


class ConnectionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=64, pattern=r"^[^\x00-\x1f]+$")
    kind: Literal[
        "openai",
        "openai_compat",
        "anthropic",
        "anthropic_compat",
        "gemini",
        "openrouter",
        "xai",
        "kimi",
        "copilot",
        "muse",
    ]
    auth_type: Literal["api_key", "oauth"] = "api_key"
    base_url: str = Field(default="", max_length=512)
    append_v1: bool = True
    api_format: Literal["chat", "responses"] = "chat"
    custom_user_agent: str = Field(default="", max_length=160)
    idle_timeout_seconds: Optional[int] = Field(default=None, ge=5, le=600)
    region: str = Field(default="", max_length=32)
    plan: str = Field(default="", max_length=32)
    template_id: str = Field(default="", max_length=64)
    model: str = Field(
        default="", max_length=160, pattern=r"^([a-zA-Z0-9][a-zA-Z0-9_.:/@-]*)?$"
    )
    api_key: str = Field(default="", max_length=2048)
    prompt_cache: bool = False
    is_default: bool = False


class ManualModelIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: str = Field(min_length=1, max_length=160, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]*$")
    name: str = Field(default="", max_length=160)
    context_window: Optional[int] = Field(default=None, ge=1024, le=10_000_000)
    max_output: Optional[int] = Field(default=None, ge=256, le=1_000_000)
    supports_reasoning: Optional[bool] = None


class ModelPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    hidden: Optional[bool] = None
    context_window: Optional[int] = Field(default=None, ge=1024, le=10_000_000)
    max_output: Optional[int] = Field(default=None, ge=256, le=1_000_000)
    supports_reasoning: Optional[bool] = None
    reset_defaults: bool = False


def _is_local_connection(template_id: str, url: str) -> bool:
    if template_id in ("ollama", "lmstudio"):
        return True
    if not url:
        return False
    host = (urlsplit(url).hostname or "").lower()
    return host in ("localhost", "127.0.0.1", "host.docker.internal") or host.startswith(
        ("192.168.", "10.", "172.")
    )


def _validate_key(key: str, *, required: bool) -> Optional[str]:
    k = key.strip()
    if not k:
        if required:
            raise HTTPException(422, "Укажите API-ключ.")
        return None
    if not k.isascii() or not k.isprintable() or any(ch.isspace() for ch in k):
        raise HTTPException(
            422, "API-ключ должен содержать только печатные ASCII-символы без пробелов."
        )
    return k


def _validate_model(kind: str, model: str, base_url: str):
    if ".." in model or "//" in model:
        raise HTTPException(422, "Некорректный идентификатор модели.")
    if kind == "muse" and not base_url and model not in provider.MUSE_MODELS:
        raise HTTPException(
            422,
            "Для официального Muse выберите: " + ", ".join(provider.MUSE_MODELS),
        )


def install(app, db, owner):
    @app.get("/api/providers")
    def list_connections(auth=Depends(owner)):
        with db.connect() as c:
            env_prov, env_model = provider.defaults()
            env_ready = provider.env_default_ready()
            items = list_public(c)
            for item in items:
                item["models_count"] = (
                    q(
                        c,
                        "SELECT count(*) FROM provider_models WHERE provider_id=:pid AND NOT hidden",
                        pid=item["id"],
                    ).scalar()
                    or 0
                )
            return {
                "items": items,
                "kinds": KIND_META,
                "core_kinds": list(CORE_KINDS),
                "muse_models": list(provider.MUSE_MODELS),
                "env_default": {
                    "provider": env_prov,
                    "model": env_model,
                    "configured": env_ready,
                },
            }

    @app.post("/api/providers")
    def create_connection(data: ConnectionIn, auth=Depends(owner)):
        canon, legacy_custom = canonical_kind(data.kind)
        try:
            url = normalize_url(data.kind, data.base_url, allow_local=True)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
        local = _is_local_connection(data.template_id, url)
        key = _validate_key(data.api_key, required=not local)
        chosen_model = (data.model or KIND_META[canon]["default_model"]).strip()
        if not chosen_model:
            raise HTTPException(422, "Укажите ID модели.")
        _validate_model(canon, chosen_model, url)
        cache_flag = bool(data.prompt_cache) and KIND_META[canon]["supports_cache"]
        api_format = (
            data.api_format
            if KIND_META[canon].get("supports_responses_api")
            else "chat"
        )
        cid = uuid4().hex
        enc = encrypt_key(cid, key or "")
        hint = mask_key(key or "")
        with db.begin() as c:
            count = q(c, "SELECT count(*) FROM provider_connections").scalar()
            if count >= 40:
                raise HTTPException(422, "Максимум 40 подключений провайдеров.")
            make_default = data.is_default or (
                not provider.env_default_ready()
                and not q(
                    c, "SELECT 1 FROM provider_connections WHERE is_default=true"
                ).first()
            )
            if make_default:
                q(
                    c,
                    "UPDATE provider_connections SET is_default=false WHERE is_default=true",
                )
            q(
                c,
                """INSERT INTO provider_connections
                (id,name,kind,base_url,model,api_key_enc,key_hint,prompt_cache,is_default,
                 auth_type,append_v1,api_format,custom_user_agent,idle_timeout_seconds,
                 region,plan,template_id,custom_url)
                VALUES(:id,:name,:kind,:url,:model,:enc,:hint,:cache,:def,
                       :auth,:av1,:fmt,:ua,:ito,:reg,:plan,:tid,:cust)""",
                id=cid,
                name=data.name,
                kind=canon,
                url=url,
                model=chosen_model,
                enc=enc,
                hint=hint,
                cache=cache_flag,
                **{"def": make_default},
                auth=data.auth_type,
                av1=bool(data.append_v1),
                fmt=api_format,
                ua=data.custom_user_agent,
                ito=data.idle_timeout_seconds,
                reg=data.region,
                plan=data.plan,
                tid=data.template_id,
                cust=bool(legacy_custom or url),
            )
            row = q(c, "SELECT * FROM provider_connections WHERE id=:id", id=cid).one()
            return _public_row(row)

    @app.put("/api/providers/{pid}")
    def update_connection(pid: str, data: ConnectionIn, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        canon, legacy_custom = canonical_kind(data.kind)
        key = _validate_key(data.api_key, required=False)
        try:
            url = normalize_url(data.kind, data.base_url, allow_local=True)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
        chosen_model = (data.model or KIND_META[canon]["default_model"]).strip()
        if not chosen_model:
            raise HTTPException(422, "Укажите ID модели.")
        _validate_model(canon, chosen_model, url)
        cache_flag = bool(data.prompt_cache) and KIND_META[canon]["supports_cache"]
        api_format = (
            data.api_format
            if KIND_META[canon].get("supports_responses_api")
            else "chat"
        )
        with db.begin() as c:
            existing = q(
                c, "SELECT id FROM provider_connections WHERE id=:id", id=pid
            ).first()
            if not existing:
                raise HTTPException(404, "Подключение не найдено")
            if data.is_default:
                q(
                    c,
                    "UPDATE provider_connections SET is_default=false WHERE is_default=true",
                )
            common = dict(
                id=pid,
                name=data.name,
                kind=canon,
                url=url,
                model=chosen_model,
                cache=cache_flag,
                av1=bool(data.append_v1),
                fmt=api_format,
                ua=data.custom_user_agent,
                ito=data.idle_timeout_seconds,
                reg=data.region,
                plan=data.plan,
                tid=data.template_id,
                cust=bool(legacy_custom or url),
                **{"def": data.is_default},
            )
            if key is not None:
                q(
                    c,
                    """UPDATE provider_connections
                    SET name=:name,kind=:kind,base_url=:url,model=:model,
                        api_key_enc=:enc,key_hint=:hint,prompt_cache=:cache,
                        is_default=:def,append_v1=:av1,api_format=:fmt,
                        custom_user_agent=:ua,idle_timeout_seconds=:ito,
                        region=:reg,plan=:plan,template_id=:tid,custom_url=:cust,
                        updated_at=now()
                    WHERE id=:id""",
                    enc=encrypt_key(pid, key),
                    hint=mask_key(key),
                    **common,
                )
            else:
                q(
                    c,
                    """UPDATE provider_connections
                    SET name=:name,kind=:kind,base_url=:url,model=:model,
                        prompt_cache=:cache,is_default=:def,append_v1=:av1,
                        api_format=:fmt,custom_user_agent=:ua,
                        idle_timeout_seconds=:ito,region=:reg,plan=:plan,
                        template_id=:tid,custom_url=:cust,updated_at=now()
                    WHERE id=:id""",
                    **common,
                )
            row = q(c, "SELECT * FROM provider_connections WHERE id=:id", id=pid).one()
            return _public_row(row)

    @app.patch("/api/providers/{pid}/model")
    def switch_model_only(pid: str, body: dict, auth=Depends(owner)):
        """Safely switch a provider's active model (and default flag) without touching base_url/auth/settings."""
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        model_id = str((body or {}).get("model") or "").strip()
        if not model_id or len(model_id) > 160:
            raise HTTPException(422, "Укажите ID модели.")
        make_default = bool((body or {}).get("is_default", True))
        chat_id = str((body or {}).get("chat_id") or "").strip()
        with db.begin() as c:
            row = q(
                c, "SELECT * FROM provider_connections WHERE id=:id", id=pid
            ).first()
            if not row:
                raise HTTPException(404, "Подключение не найдено")
            _validate_model(row.kind, model_id, row.base_url or "")
            if make_default:
                q(
                    c,
                    "UPDATE provider_connections SET is_default=false WHERE is_default=true",
                )
            q(
                c,
                "UPDATE provider_connections SET model=:m, is_default=CASE WHEN :d THEN true ELSE is_default END, updated_at=now() WHERE id=:id",
                m=model_id,
                d=make_default,
                id=pid,
            )
            if chat_id and make_default:
                q(
                    c,
                    "UPDATE model_settings SET selected='default' WHERE chat_id=:cid",
                    cid=chat_id,
                )
            updated = q(
                c, "SELECT * FROM provider_connections WHERE id=:id", id=pid
            ).first()
            return _public_row(updated)

    @app.post("/api/providers/{pid}/default")
    def set_default(pid: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        with db.begin() as c:
            if not q(
                c, "SELECT 1 FROM provider_connections WHERE id=:id", id=pid
            ).first():
                raise HTTPException(404, "Подключение не найдено")
            q(
                c,
                "UPDATE provider_connections SET is_default=false WHERE is_default=true",
            )
            q(
                c,
                "UPDATE provider_connections SET is_default=true,updated_at=now() WHERE id=:id",
                id=pid,
            )
            return {"ok": True, "default": pid}

    @app.post("/api/providers/{pid}/test")
    def test_connection(pid: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        with db.connect() as c:
            conn = get_decrypted(c, pid)
        if not conn:
            raise HTTPException(404, "Подключение не найдено")
        started = time.monotonic()
        try:
            reply = provider.generate_connection(
                conn,
                [
                    {"role": "system", "content": "You are a connectivity test."},
                    {"role": "user", "content": "Reply with OK."},
                ],
                retries=False,
            )
        except provider.ProviderError as e:
            with db.begin() as c:
                q(
                    c,
                    "UPDATE provider_connections SET last_error=:err WHERE id=:id",
                    err=str(e)[:240],
                    id=pid,
                )
            return {
                "ok": False,
                "latency_ms": int((time.monotonic() - started) * 1000),
                "error": str(e),
            }
        with db.begin() as c:
            q(
                c,
                "UPDATE provider_connections SET last_error='' WHERE id=:id",
                id=pid,
            )
        return {
            "ok": True,
            "latency_ms": int((time.monotonic() - started) * 1000),
            "model": conn["model"],
            "reply": str(reply)[:120],
            "tokens": getattr(reply, "tokens", None),
            "cache_tokens": getattr(reply, "cache_tokens", None),
        }

    @app.get("/api/providers/{pid}/models")
    def get_models(pid: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        with db.connect() as c:
            row = q(
                c,
                "SELECT id, models_fetched_at FROM provider_connections WHERE id=:id",
                id=pid,
            ).first()
            if not row:
                raise HTTPException(404, "Подключение не найдено")
            return {
                "items": list_provider_models(c, pid),
                "fetched_at": (
                    row.models_fetched_at.isoformat() if row.models_fetched_at else None
                ),
            }

    @app.post("/api/providers/{pid}/models/refresh")
    def refresh_models(pid: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        with db.connect() as c:
            conn = get_decrypted(c, pid)
        if not conn:
            raise HTTPException(404, "Подключение не найдено")
        try:
            discovered = provider.list_models(conn)
        except provider.ProviderError as exc:
            with db.connect() as c:
                existing = list_provider_models(c, pid)
            return {
                "ok": False,
                "error": f"Провайдер не вернул список моделей — укажите ID вручную ({exc})",
                "items": existing,
            }
        if not discovered:
            with db.connect() as c:
                existing = list_provider_models(c, pid)
            return {
                "ok": False,
                "error": "Провайдер не вернул список моделей — укажите ID вручную",
                "items": existing,
            }
        with db.begin() as c:
            saved = save_discovered_models(c, pid, discovered)
        return {
            "ok": True,
            "count": len(discovered),
            "items": saved,
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }

    @app.post("/api/providers/{pid}/models")
    def add_manual_model(pid: str, data: ManualModelIn, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        meta = provider.infer_model_meta(data.id)
        mid = uuid4().hex
        with db.begin() as c:
            if not q(
                c, "SELECT 1 FROM provider_connections WHERE id=:id", id=pid
            ).first():
                raise HTTPException(404, "Подключение не найдено")
            existing = q(
                c,
                "SELECT id FROM provider_models WHERE provider_id=:pid AND model_id=:mid",
                pid=pid,
                mid=data.id,
            ).first()
            if existing:
                q(
                    c,
                    """UPDATE provider_models
                    SET name=:name, context_window=:ctx, max_output=:mo,
                        supports_reasoning=:sr, source='manual', hidden=false
                    WHERE id=:id""",
                    id=existing.id,
                    name=(data.name or data.id)[:160],
                    ctx=data.context_window or meta["context_window"],
                    mo=data.max_output or meta["max_output"],
                    sr=(
                        data.supports_reasoning
                        if data.supports_reasoning is not None
                        else meta["supports_reasoning"]
                    ),
                )
                row = q(c, "SELECT * FROM provider_models WHERE id=:id", id=existing.id).one()
            else:
                q(
                    c,
                    """INSERT INTO provider_models
                    (id,provider_id,model_id,name,owned_by,context_window,max_output,
                     supports_reasoning,input_modalities,output_modalities,is_chat,source,hidden)
                    VALUES(:id,:pid,:mid,:name,'manual',:ctx,:mo,:sr,
                           CAST(:inp AS jsonb),CAST(:out AS jsonb),:chat,'manual',false)""",
                    id=mid,
                    pid=pid,
                    mid=data.id,
                    name=(data.name or data.id)[:160],
                    ctx=data.context_window or meta["context_window"],
                    mo=data.max_output or meta["max_output"],
                    sr=(
                        data.supports_reasoning
                        if data.supports_reasoning is not None
                        else meta["supports_reasoning"]
                    ),
                    inp=json.dumps(meta["input"]),
                    out=json.dumps(meta["output"]),
                    chat=meta["is_chat"],
                )
                row = q(c, "SELECT * FROM provider_models WHERE id=:id", id=mid).one()
            return _public_model(row)

    @app.patch("/api/models/{model_id}")
    def patch_model(model_id: str, data: ModelPatchIn, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", model_id):
            raise HTTPException(404, "Модель не найдена")
        with db.begin() as c:
            row = q(c, "SELECT * FROM provider_models WHERE id=:id", id=model_id).first()
            if not row:
                raise HTTPException(404, "Модель не найдена")
            if data.reset_defaults:
                meta = provider.infer_model_meta(row.model_id)
                q(
                    c,
                    """UPDATE provider_models
                    SET name=:name, context_window=:ctx, max_output=:mo,
                        supports_reasoning=:sr
                    WHERE id=:id""",
                    id=model_id,
                    name=row.model_id,
                    ctx=meta["context_window"],
                    mo=meta["max_output"],
                    sr=meta["supports_reasoning"],
                )
            else:
                q(
                    c,
                    """UPDATE provider_models
                    SET name=coalesce(:name, name),
                        hidden=coalesce(:hidden, hidden),
                        context_window=coalesce(:ctx, context_window),
                        max_output=coalesce(:mo, max_output),
                        supports_reasoning=coalesce(:sr, supports_reasoning)
                    WHERE id=:id""",
                    id=model_id,
                    name=data.name,
                    hidden=data.hidden,
                    ctx=data.context_window,
                    mo=data.max_output,
                    sr=data.supports_reasoning,
                )
            updated = q(c, "SELECT * FROM provider_models WHERE id=:id", id=model_id).one()
            return _public_model(updated)

    @app.delete("/api/models/{model_id}")
    def delete_manual_model(model_id: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", model_id):
            raise HTTPException(404, "Модель не найдена")
        with db.begin() as c:
            row = q(
                c, "SELECT id, source FROM provider_models WHERE id=:id", id=model_id
            ).first()
            if not row:
                raise HTTPException(404, "Модель не найдена")
            if row.source != "manual":
                raise HTTPException(
                    409, "Модели от провайдера нельзя удалить — можно скрыть."
                )
            q(c, "DELETE FROM provider_models WHERE id=:id", id=model_id)
        return {"ok": True}

    @app.delete("/api/providers/{pid}")
    def delete_connection(pid: str, auth=Depends(owner)):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            raise HTTPException(404, "Подключение не найдено")
        with db.begin() as c:
            deleted = q(
                c, "DELETE FROM provider_connections WHERE id=:id RETURNING id", id=pid
            ).first()
            if not deleted:
                raise HTTPException(404, "Подключение не найдено")
        return {"ok": True}

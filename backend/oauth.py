"""OAuth 2.0 (Authorization Code + PKCE, Device Flow, Manual Bearer) for AI providers.

Tokens are encrypted at rest via provider_vault (AES-256-GCM + HKDF from SECRET_KEY)
and refreshed via a process-local single-flight lock 5 minutes before expiry.
"""

import base64
import hashlib
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from threading import Lock
from typing import Optional
from urllib.parse import urlencode
from uuid import uuid4

import httpx
from fastapi import Depends, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import provider_vault
else:
    import provider_vault

OAUTH_CONFIG = {
    "openai": {
        "flow": "pkce",
        "auth_url": "https://auth.openai.com/oauth/authorize",
        "token_url": "https://auth.openai.com/oauth/token",
        "client_id_env": "OAUTH_OPENAI_CLIENT_ID",
        "default_client_id": "app_EMoamEEZ73f0CkXaXp7hrann",
        "scope": "openid profile email offline_access",
        "default_base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
    },
    "anthropic": {
        "flow": "pkce",
        "auth_url": "https://claude.ai/oauth/authorize",
        "token_url": "https://console.anthropic.com/v1/oauth/token",
        "client_id_env": "OAUTH_ANTHROPIC_CLIENT_ID",
        "default_client_id": "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
        "scope": "org:create_api_key user:profile user:inference",
        "default_base_url": "https://api.anthropic.com/v1",
        "default_model": "claude-sonnet-4-6",
    },
    "openrouter": {
        "flow": "pkce",
        "auth_url": "https://openrouter.ai/auth",
        "token_url": "https://openrouter.ai/api/v1/auth/keys",
        "client_id_env": "OAUTH_OPENROUTER_CLIENT_ID",
        "default_client_id": "shawarmaagent",
        "scope": "",
        "default_base_url": "https://openrouter.ai/api/v1",
        "default_model": "openai/gpt-4o-mini",
    },
    "xai": {
        "flow": "pkce",
        "auth_url": "https://accounts.x.ai/oauth2/authorize",
        "token_url": "https://accounts.x.ai/oauth2/token",
        "client_id_env": "OAUTH_XAI_CLIENT_ID",
        "default_client_id": "shawarmaagent",
        "scope": "openid offline_access",
        "default_base_url": "https://api.x.ai/v1",
        "default_model": "grok-3-mini",
    },
    "kimi": {
        "flow": "device",
        "device_url": "https://auth.kimi.com/api/oauth/device_authorization",
        "token_url": "https://auth.kimi.com/api/oauth/token",
        "client_id_env": "OAUTH_KIMI_CLIENT_ID",
        "default_client_id": "17e5f671-d194-4dfb-9706-5516cb48c098",
        "scope": "openid offline_access",
        "default_base_url": "https://api.kimi.com/coding/v1",
        "default_model": "kimi-for-coding",
    },
    "copilot": {
        "flow": "device",
        "device_url": "https://github.com/login/device/code",
        "token_url": "https://github.com/login/oauth/access_token",
        "copilot_token_url": "https://api.github.com/copilot_internal/v2/token",
        "client_id_env": "OAUTH_COPILOT_CLIENT_ID",
        "default_client_id": "Iv1.b507a08c87ecfe98",
        "scope": "read:user",
        "default_base_url": "https://api.githubcopilot.com",
        "default_model": "gpt-4o",
    },
}

_REFRESH_LOCKS: dict[str, Lock] = {}
_REFRESH_GUARD = Lock()
_COPILOT_CACHE: dict[str, tuple[str, float]] = {}


def q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    q(
        c,
        """CREATE TABLE IF NOT EXISTS oauth_pending (
        state text PRIMARY KEY,
        kind text NOT NULL,
        code_verifier text NOT NULL DEFAULT '',
        redirect_uri text NOT NULL DEFAULT '',
        provider_id text NOT NULL DEFAULT '',
        device_code text NOT NULL DEFAULT '',
        interval_sec integer NOT NULL DEFAULT 5,
        label text NOT NULL DEFAULT '',
        expires_at timestamptz NOT NULL
        )""",
    )
    q(
        c,
        "CREATE INDEX IF NOT EXISTS oauth_pending_exp ON oauth_pending(expires_at)",
    )


def _client_id(kind: str) -> str:
    cfg = OAUTH_CONFIG[kind]
    return os.getenv(cfg["client_id_env"], "").strip() or cfg["default_client_id"]


def _redirect_uri() -> str:
    domain = os.environ.get("DOMAIN", "localhost").strip()
    return f"https://{domain}/oauth/callback"


def _pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    return verifier, challenge


def _lock_for(conn_id: str) -> Lock:
    with _REFRESH_GUARD:
        lock = _REFRESH_LOCKS.get(conn_id)
        if lock is None:
            lock = Lock()
            _REFRESH_LOCKS[conn_id] = lock
        return lock


def start(c, kind: str, *, provider_id: str = "", label: str = "") -> dict:
    if kind not in OAUTH_CONFIG or OAUTH_CONFIG[kind]["flow"] != "pkce":
        raise HTTPException(422, f"Провайдер {kind} не использует PKCE OAuth.")
    cfg = OAUTH_CONFIG[kind]
    state = secrets.token_urlsafe(24)
    verifier, challenge = _pkce_pair()
    redirect_uri = _redirect_uri()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
    q(c, "DELETE FROM oauth_pending WHERE expires_at < now()")
    q(
        c,
        """INSERT INTO oauth_pending(state,kind,code_verifier,redirect_uri,provider_id,label,expires_at)
        VALUES(:s,:k,:v,:r,:p,:l,:e)""",
        s=state,
        k=kind,
        v=verifier,
        r=redirect_uri,
        p=provider_id,
        l=label[:64],
        e=expires_at,
    )
    params = {
        "response_type": "code",
        "client_id": _client_id(kind),
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if cfg.get("scope"):
        params["scope"] = cfg["scope"]
    if kind == "openrouter":
        params = {
            "callback_url": redirect_uri + "?" + urlencode({"state": state}),
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    return {
        "url": cfg["auth_url"] + "?" + urlencode(params),
        "state": state,
        "redirect_uri": redirect_uri,
    }


def _store_oauth_connection(
    c,
    *,
    kind: str,
    access_token: str,
    refresh_token: str = "",
    expires_in: Optional[int] = None,
    provider_id: str = "",
    label: str = "",
    base_url: str = "",
    model: str = "",
    manual: bool = False,
) -> dict:
    cfg = OAUTH_CONFIG.get(kind, {})
    expires_at = (
        datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
        if expires_in and not manual
        else None
    )
    if provider_id:
        existing = q(
            c, "SELECT id FROM provider_connections WHERE id=:id", id=provider_id
        ).first()
        if existing:
            enc_tok = provider_vault.encrypt_key(provider_id, access_token)
            enc_ref = (
                provider_vault.encrypt_key(provider_id, refresh_token)
                if refresh_token
                else None
            )
            q(
                c,
                """UPDATE provider_connections
                SET auth_type='oauth', api_key_enc=:tok, key_hint=:hint,
                    oauth_refresh_enc=coalesce(:ref, oauth_refresh_enc),
                    oauth_expires_at=:exp, oauth_manual=:man, updated_at=now()
                WHERE id=:id""",
                id=provider_id,
                tok=enc_tok,
                hint=provider_vault.mask_key(access_token),
                ref=enc_ref,
                exp=expires_at,
                man=manual,
            )
            row = q(
                c,
                "SELECT * FROM provider_connections WHERE id=:id",
                id=provider_id,
            ).one()
            return provider_vault._public_row(row)

    cid = uuid4().hex
    chosen_url = (base_url or cfg.get("default_base_url", "")).strip()
    chosen_model = (model or cfg.get("default_model", "gpt-4o-mini")).strip()
    chosen_name = (
        label
        or f"{provider_vault.KIND_META.get(kind, {}).get('label', kind)} (OAuth)"
    )[:64]
    enc_tok = provider_vault.encrypt_key(cid, access_token)
    enc_ref = provider_vault.encrypt_key(cid, refresh_token) if refresh_token else None
    make_default = not q(
        c, "SELECT 1 FROM provider_connections WHERE is_default=true"
    ).first()
    q(
        c,
        """INSERT INTO provider_connections
        (id,name,kind,base_url,model,api_key_enc,key_hint,prompt_cache,is_default,
         auth_type,append_v1,api_format,oauth_refresh_enc,oauth_expires_at,oauth_manual)
        VALUES(:id,:name,:kind,:url,:model,:tok,:hint,:cache,:def,
               'oauth',true,'chat',:ref,:exp,:man)""",
        id=cid,
        name=chosen_name,
        kind=kind,
        url=chosen_url,
        model=chosen_model,
        tok=enc_tok,
        hint=provider_vault.mask_key(access_token),
        cache=(kind == "anthropic"),
        **{"def": make_default},
        ref=enc_ref,
        exp=expires_at,
        man=manual,
    )
    row = q(c, "SELECT * FROM provider_connections WHERE id=:id", id=cid).one()
    return provider_vault._public_row(row)


def callback(c, state: str, code: str) -> dict:
    row = q(
        c,
        "SELECT * FROM oauth_pending WHERE state=:s AND expires_at > now()",
        s=state,
    ).first()
    if not row:
        raise HTTPException(400, "Сессия OAuth истекла или недействительна.")
    kind = row.kind
    cfg = OAUTH_CONFIG[kind]
    q(c, "DELETE FROM oauth_pending WHERE state=:s", s=state)
    payload = {
        "grant_type": "authorization_code",
        "code": code,
        "client_id": _client_id(kind),
        "redirect_uri": row.redirect_uri,
        "code_verifier": row.code_verifier,
    }
    if kind == "openrouter":
        payload = {
            "code": code,
            "code_verifier": row.code_verifier,
            "code_challenge_method": "S256",
        }
    try:
        resp = httpx.post(
            cfg["token_url"],
            json=payload,
            headers={"Accept": "application/json"},
            timeout=20.0,
        )
    except httpx.HTTPError:
        raise HTTPException(502, "Не удалось обменять код OAuth на токен.") from None
    if not resp.is_success:
        raise HTTPException(
            502, f"Провайдер OAuth отклонил обмен кода: HTTP {resp.status_code}"
        )
    data = resp.json()
    token = data.get("access_token") or data.get("key") or ""
    if not token:
        raise HTTPException(502, "Провайдер OAuth не вернул токен доступа.")
    return _store_oauth_connection(
        c,
        kind=kind,
        access_token=token,
        refresh_token=data.get("refresh_token") or "",
        expires_in=data.get("expires_in"),
        provider_id=row.provider_id,
        label=row.label,
    )


def device_start(c, kind: str, *, provider_id: str = "", label: str = "") -> dict:
    if kind not in OAUTH_CONFIG or OAUTH_CONFIG[kind]["flow"] != "device":
        raise HTTPException(422, f"Провайдер {kind} не использует Device Flow.")
    cfg = OAUTH_CONFIG[kind]
    try:
        resp = httpx.post(
            cfg["device_url"],
            data={"client_id": _client_id(kind), "scope": cfg.get("scope", "")},
            headers={"Accept": "application/json"},
            timeout=20.0,
        )
    except httpx.HTTPError:
        raise HTTPException(502, "Не удалось запросить код устройства.") from None
    if not resp.is_success:
        raise HTTPException(502, f"Ошибка запуска Device Flow: HTTP {resp.status_code}")
    data = resp.json()
    device_code = data.get("device_code") or ""
    user_code = data.get("user_code") or ""
    verification_uri = data.get("verification_uri") or data.get("verification_uri_complete") or ""
    interval = int(data.get("interval") or 5)
    expires_in = min(int(data.get("expires_in") or 600), 900)
    if not device_code or not user_code:
        raise HTTPException(502, "Неполный ответ Device Flow.")
    state = secrets.token_urlsafe(24)
    q(c, "DELETE FROM oauth_pending WHERE expires_at < now()")
    q(
        c,
        """INSERT INTO oauth_pending(state,kind,device_code,interval_sec,provider_id,label,expires_at)
        VALUES(:s,:k,:dc,:iv,:p,:l,:e)""",
        s=state,
        k=kind,
        dc=device_code,
        iv=interval,
        p=provider_id,
        l=label[:64],
        e=datetime.now(timezone.utc) + timedelta(seconds=expires_in),
    )
    return {
        "state": state,
        "user_code": user_code,
        "verification_uri": verification_uri,
        "verification_uri_complete": data.get("verification_uri_complete") or verification_uri,
        "interval": interval,
        "expires_in": expires_in,
    }


def device_poll(c, kind: str, state: str) -> dict:
    row = q(
        c,
        "SELECT * FROM oauth_pending WHERE state=:s AND kind=:k AND expires_at > now()",
        s=state,
        k=kind,
    ).first()
    if not row:
        raise HTTPException(400, "Сессия входа истекла. Запустите вход заново.")
    cfg = OAUTH_CONFIG[kind]
    try:
        resp = httpx.post(
            cfg["token_url"],
            data={
                "client_id": _client_id(kind),
                "device_code": row.device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
            headers={"Accept": "application/json"},
            timeout=20.0,
        )
    except httpx.HTTPError:
        raise HTTPException(502, "Сбой опроса Device Flow.") from None
    data = resp.json() if resp.content else {}
    err = data.get("error")
    if err in ("authorization_pending", "slow_down"):
        return {
            "status": "pending",
            "interval": row.interval_sec + (5 if err == "slow_down" else 0),
        }
    if err:
        q(c, "DELETE FROM oauth_pending WHERE state=:s", s=state)
        raise HTTPException(400, f"Авторизация отклонена: {err}")
    token = data.get("access_token") or ""
    if not token:
        return {"status": "pending", "interval": row.interval_sec}
    q(c, "DELETE FROM oauth_pending WHERE state=:s", s=state)
    conn = _store_oauth_connection(
        c,
        kind=kind,
        access_token=token,
        refresh_token=data.get("refresh_token") or "",
        expires_in=data.get("expires_in"),
        provider_id=row.provider_id,
        label=row.label,
    )
    return {"status": "connected", "connection": conn}


def refresh(db, conn: dict) -> dict:
    """Single-flight OAuth token refresh 5 minutes before expiry."""
    if conn.get("auth_type") != "oauth" or conn.get("oauth_manual"):
        return conn
    exp = conn.get("oauth_expires_at")
    if not exp:
        return conn
    now = datetime.now(timezone.utc)
    if isinstance(exp, str):
        exp = datetime.fromisoformat(exp)
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if exp - now > timedelta(minutes=5):
        return conn
    kind = conn["kind"]
    cfg = OAUTH_CONFIG.get(kind)
    if not cfg or not conn.get("oauth_refresh_token"):
        return conn
    with _lock_for(conn["id"]):
        # Re-read inside the single-flight lock so concurrent requests don't double-refresh.
        with db.connect() as c:
            fresh = provider_vault.get_decrypted(c, conn["id"])
        if not fresh:
            return conn
        fexp = fresh.get("oauth_expires_at")
        if fexp and (fexp - datetime.now(timezone.utc)) > timedelta(minutes=5):
            return fresh
        try:
            resp = httpx.post(
                cfg["token_url"],
                json={
                    "grant_type": "refresh_token",
                    "refresh_token": fresh["oauth_refresh_token"],
                    "client_id": _client_id(kind),
                },
                headers={"Accept": "application/json"},
                timeout=20.0,
            )
            if not resp.is_success:
                return fresh
            data = resp.json()
            new_tok = data.get("access_token") or ""
            if not new_tok:
                return fresh
            new_ref = data.get("refresh_token") or fresh["oauth_refresh_token"]
            new_exp = (
                datetime.now(timezone.utc) + timedelta(seconds=int(data["expires_in"]))
                if data.get("expires_in")
                else None
            )
            with db.begin() as c:
                q(
                    c,
                    """UPDATE provider_connections
                    SET api_key_enc=:tok, key_hint=:hint, oauth_refresh_enc=:ref,
                        oauth_expires_at=:exp, updated_at=now()
                    WHERE id=:id""",
                    id=conn["id"],
                    tok=provider_vault.encrypt_key(conn["id"], new_tok),
                    hint=provider_vault.mask_key(new_tok),
                    ref=provider_vault.encrypt_key(conn["id"], new_ref),
                    exp=new_exp,
                )
            fresh["api_key"] = new_tok
            fresh["oauth_refresh_token"] = new_ref
            fresh["oauth_expires_at"] = new_exp
            return fresh
        except Exception:
            return fresh


def exchange_copilot_token(conn_id: str, github_token: str) -> str:
    """Exchange GitHub OAuth token for a short-lived Copilot API bearer token."""
    cached = _COPILOT_CACHE.get(conn_id)
    if cached and cached[1] > time.monotonic() + 60:
        return cached[0]
    resp = httpx.get(
        OAUTH_CONFIG["copilot"]["copilot_token_url"],
        headers={
            "Authorization": f"Bearer {github_token}",
            "Accept": "application/json",
            "Editor-Version": "vscode/1.95.0",
            "Editor-Plugin-Version": "copilot-chat/0.22.0",
            "Copilot-Integration-Id": "vscode-chat",
        },
        timeout=15.0,
    )
    if not resp.is_success:
        raise HTTPException(
            502, f"Не удалось получить токен Copilot: HTTP {resp.status_code}"
        )
    data = resp.json()
    token = data.get("token") or ""
    if not token:
        raise HTTPException(502, "Пустой токен Copilot")
    expires_at = float(data.get("expires_at") or (time.time() + 1200))
    ttl = max(60.0, expires_at - time.time())
    _COPILOT_CACHE[conn_id] = (token, time.monotonic() + ttl)
    return token


def revoke(c, conn_id: str):
    _COPILOT_CACHE.pop(conn_id, None)
    q(
        c,
        "UPDATE provider_connections SET oauth_refresh_enc=NULL, oauth_expires_at=NULL WHERE id=:id",
        id=conn_id,
    )


class DeviceStartIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(default="", max_length=64)
    provider_id: str = Field(default="", max_length=64)


class DevicePollIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    state: str = Field(min_length=8, max_length=128)


class ManualOAuthIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=64)
    base_url: str = Field(min_length=1, max_length=512)
    bearer_token: str = Field(min_length=1, max_length=2048)
    model: str = Field(default="", max_length=160)
    provider_id: str = Field(default="", max_length=64)


def install(app, db, owner):
    @app.get("/api/oauth/{kind}/start")
    def oauth_start(
        kind: str,
        provider_id: str = "",
        label: str = "",
        auth=Depends(owner),
    ):
        with db.begin() as c:
            return start(c, kind, provider_id=provider_id, label=label)

    @app.get("/oauth/callback", response_class=HTMLResponse)
    def oauth_callback(state: str = "", code: str = ""):
        if not state or not code:
            return HTMLResponse(
                "<!doctype html><meta charset=utf-8><h2>Ошибка авторизации</h2><p>Не переданы параметры state или code.</p>",
                status_code=400,
            )
        with db.begin() as c:
            conn = callback(c, state, code)
        return HTMLResponse(
            "<!doctype html><meta charset=utf-8><body style='font-family:-apple-system,sans-serif;text-align:center;padding:48px'>"
            f"<h2>✅ {conn['name']} подключён</h2>"
            "<p>Авторизация прошла успешно. Можно вернуться в приложение ShawarmaAgent.</p>"
            "<script>if(window.opener){window.opener.postMessage({type:'shawarma-oauth-done'},'*');setTimeout(()=>window.close(),1200);}</script>"
            "</body>"
        )

    @app.post("/api/oauth/{kind}/device")
    def oauth_device(kind: str, data: DeviceStartIn, auth=Depends(owner)):
        with db.begin() as c:
            return device_start(c, kind, provider_id=data.provider_id, label=data.label)

    @app.post("/api/oauth/{kind}/device/poll")
    def oauth_device_poll(kind: str, data: DevicePollIn, auth=Depends(owner)):
        with db.begin() as c:
            return device_poll(c, kind, data.state)

    @app.post("/api/oauth/{kind}/manual")
    def oauth_manual(kind: str, data: ManualOAuthIn, auth=Depends(owner)):
        if kind not in provider_vault.KIND_META:
            raise HTTPException(422, "Неизвестный тип провайдера.")
        tok = data.bearer_token.strip()
        if not tok.isascii() or any(ch.isspace() for ch in tok):
            raise HTTPException(422, "Некорректный Bearer-токен.")
        try:
            url = provider_vault.normalize_url(kind, data.base_url, allow_local=True)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        with db.begin() as c:
            return _store_oauth_connection(
                c,
                kind=kind,
                access_token=tok,
                provider_id=data.provider_id,
                label=data.name,
                base_url=url,
                model=data.model,
                manual=True,
            )

    @app.post("/api/providers/{pid}/reauth")
    def reauth(pid: str, auth=Depends(owner)):
        with db.begin() as c:
            row = q(
                c,
                "SELECT id,kind,name FROM provider_connections WHERE id=:id",
                id=pid,
            ).first()
            if not row:
                raise HTTPException(404, "Подключение не найдено")
            cfg = OAUTH_CONFIG.get(row.kind)
            if not cfg:
                raise HTTPException(422, "Этот тип провайдера не поддерживает OAuth.")
            if cfg["flow"] == "device":
                return {
                    "flow": "device",
                    **device_start(c, row.kind, provider_id=row.id, label=row.name),
                }
            return {
                "flow": "pkce",
                **start(c, row.kind, provider_id=row.id, label=row.name),
            }

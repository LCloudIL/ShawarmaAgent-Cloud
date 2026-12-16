"""Single-owner TOTP second factor and revocable trusted devices."""

import os, hashlib, hmac, secrets, time, json, re
from pathlib import Path
from datetime import datetime, timezone
from fastapi import Request, Response, Depends, HTTPException
from pydantic import BaseModel, Field, StrictBool
from itsdangerous import URLSafeTimedSerializer, BadData
import pyotp

COOKIE = "__Host-shawarma"
REMEMBER = 30 * 86400
SHORT = 12 * 3600


def seed():
    try:
        raw = (
            Path(os.environ.get("TOTP_FILE", "/run/secrets/owner_totp"))
            .read_text()
            .strip()
        )
        if not re.fullmatch("[A-Z2-7]{32}", raw):
            raise ValueError()
        return raw
    except (ValueError, OSError):
        raise RuntimeError(
            "TOTP is required: configure the owner enrollment file before starting the API"
        ) from None


class Login(BaseModel):
    password: str = Field(max_length=512)
    code: str = Field(pattern=r"^[0-9]{6}$")
    remember: StrictBool = False


def install(app, cache, secret, password):
    # The server-side identifier is a digest, never the cookie value.
    def sign():
        digest = hmac.digest(
            secret.encode(), ("v3:" + password + "\0" + seed()).encode(), "sha256"
        )
        return URLSafeTimedSerializer(digest, salt="shawarma-device-v3")

    def key(token):
        return hashlib.sha256(token.encode()).hexdigest()

    def owner(r: Request):
        try:
            sid = key(sign().loads(r.cookies.get(COOKIE, ""), max_age=REMEMBER))
            if cache.exists("session:" + sid):
                return sid
        except BadData:
            pass
        raise HTTPException(401, "Sign-in required")

    def clear(response):
        response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict")

    def issue_session(r: Request, response: Response, *, remember: bool = False):
        token = secrets.token_urlsafe(40)
        sid = key(token)
        now = int(time.time())
        ttl = REMEMBER if remember else SHORT
        ua = r.headers.get("user-agent", "")
        device = next(
            (
                v
                for v in ("iPhone", "iPad", "Android", "Windows", "Macintosh", "Linux")
                if v in ua
            ),
            "Browser",
        )
        info = {
            "id": secrets.token_hex(16),
            "created": now,
            "expires": now + ttl,
            "device": device,
            "remember": remember,
        }
        cache.setex("session:" + sid, ttl, json.dumps(info))
        response.set_cookie(
            COOKIE,
            sign().dumps(token),
            secure=True,
            httponly=True,
            samesite="strict",
            max_age=ttl if remember else None,
            path="/",
        )
        return sid

    owner.issue_session = issue_session

    @app.post("/api/login")
    def login(data: Login, r: Request, response: Response):
        limiter = "auth:attempt:" + key(r.client.host)
        with cache.pipeline() as pipe:
            n, ttl_left = pipe.incr(limiter).ttl(limiter).execute()
        if ttl_left < 0:
            cache.expire(limiter, 300)
        if n > 8:
            raise HTTPException(429, "Too many attempts. Wait five minutes.")
        fail = HTTPException(401, "Check your password and a new Google Authenticator code.")
        if not hmac.compare_digest(password.encode(), data.password.encode()):
            raise fail
        factor = pyotp.TOTP(seed())
        step = int(time.time()) // 30
        accepted = next(
            (
                i
                for i in (step, step - 1, step + 1)
                if factor.verify(
                    data.code, for_time=datetime.fromtimestamp(i * 30, timezone.utc)
                )
            ),
            None,
        )
        if accepted is None or not cache.set(
            "auth:used:" + str(accepted), 1, ex=125, nx=True
        ):
            raise fail
        issue_session(r, response, remember=data.remember)
        cache.delete(limiter)
        return {"ok": True}

    def records():
        for k in cache.scan_iter(match="session:*", count=100):
            data = cache.get(k)
            if not data:
                continue
            info = json.loads(data)
            if isinstance(info, dict) and "id" in info:
                yield k.decode(), info

    @app.get("/api/devices")
    def devices(sid=Depends(owner)):
        return [dict(info, current=k == "session:" + sid) for k, info in records()]

    @app.delete("/api/devices/{device}")
    def revoke(device: str, response: Response, sid=Depends(owner)):
        for k, info in records():
            if (device == "others" and k != "session:" + sid) or device == info["id"]:
                cache.delete(k)
                if k == "session:" + sid:
                    clear(response)
        return {"ok": True}

    @app.post("/api/logout")
    def logout(response: Response, sid=Depends(owner)):
        cache.delete("session:" + sid)
        clear(response)
        return {"ok": True}

    return owner

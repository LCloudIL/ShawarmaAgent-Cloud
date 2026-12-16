"""Optional owner notifications. No job text is fetched or sent."""

import base64
import hashlib
import json
import os
import re
from http.client import HTTPSConnection
from typing import Literal, Optional
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


PROVIDERS = {
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
}
MESSAGES = {"done": "Job completed.", "failed": "Failed to complete the job.",
            "task_done": "Long job completed.", "task_failed": "Long job finished with an error.",
            "service_down": "The 24/7 service crashed and is restarting.",
            "approval": "Action approval required.",
            "health": "The health check found a problem."}


def init(c):
    c.execute(
        text(
            """CREATE TABLE IF NOT EXISTS notification_targets(
        chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        target text NOT NULL, subscription text, PRIMARY KEY(chat_id,target))"""
        )
    )
    c.execute(
        text(
            """CREATE TABLE IF NOT EXISTS notification_deliveries(
        job_id text NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        target text NOT NULL, state text NOT NULL,
        attempted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(job_id,target))"""
        )
    )


def _endpoint(url):
    if not re.fullmatch(r"https://[a-z0-9.-]+/[A-Za-z0-9_~.:%?=&/+,\-]+", url):
        raise ValueError()
    parts = urlsplit(url)
    if parts.netloc not in PROVIDERS or parts.path.startswith("//"):
        raise ValueError()
    return parts.netloc, url[len("https://" + parts.netloc) :]


def _telegram_ready():
    return bool(
        re.fullmatch(r"[0-9]+:[a-zA-Z0-9_-]+", os.getenv("TELEGRAM_BOT_TOKEN", ""))
        and re.fullmatch(r"-?[0-9]+", os.getenv("TELEGRAM_CHAT_ID", ""))
    )


def _vapid():
    from py_vapid import Vapid

    return Vapid.from_string(os.environ["VAPID_PRIVATE_KEY"])


def _public_key():
    if not os.getenv("VAPID_PRIVATE_KEY") or not os.getenv("VAPID_SUBJECT"):
        return None
    try:
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

        key = _vapid().public_key.public_bytes(
            Encoding.X962, PublicFormat.UncompressedPoint
        )
        return base64.urlsafe_b64encode(key).decode().rstrip("=")
    except Exception:
        return None


def _cipher():
    from cryptography.fernet import Fernet

    key = hashlib.sha256(b"webpush-v1:" + os.environ["SECRET_KEY"].encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


class Preference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    channel: Literal["push", "telegram"]
    enabled: bool
    endpoint: Optional[str] = Field(None, max_length=4096)
    p256dh: Optional[str] = Field(None, max_length=90)
    auth: Optional[str] = Field(None, max_length=24)


def _seal(pref):
    try:
        from cryptography.hazmat.primitives.asymmetric import ec

        if not re.fullmatch(
            r"[a-zA-Z0-9_-]{87}=?", pref.p256dh or ""
        ) or not re.fullmatch(r"[a-zA-Z0-9_-]{22}(==)?", pref.auth or ""):
            raise ValueError()
        key = base64.urlsafe_b64decode(pref.p256dh + "=")
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), key)
        sub = {
            "endpoint": pref.endpoint,
            "keys": {"p256dh": pref.p256dh, "auth": pref.auth},
        }
        return _cipher().encrypt(json.dumps(sub).encode()).decode()
    except Exception:
        raise HTTPException(422, "Invalid subscription data") from None


def install(app, db, owner):
    @app.get("/api/notifications/{chat_id}")
    def settings(chat_id: str, auth=Depends(owner)):
        with db.begin() as c:
            params = {"chat": chat_id}
            if not c.execute(
                text("SELECT 1 FROM chats WHERE id=:chat"), params
            ).scalar():
                raise HTTPException(404, "Chat not found")
            targets = (
                c.execute(
                    text("SELECT target FROM notification_targets WHERE chat_id=:chat"),
                    params,
                )
                .scalars()
                .all()
            )
            records = (
                c.execute(
                    text(
                        """SELECT CASE WHEN d.target='telegram' THEN 'telegram' ELSE 'push' END AS channel,
                d.state,d.attempted_at FROM notification_deliveries d JOIN jobs j ON j.id=d.job_id
                WHERE j.chat_id=:chat ORDER BY d.attempted_at DESC LIMIT 5"""
                    ),
                    params,
                )
                .mappings()
                .all()
            )
        return dict(
            publicKey=_public_key(),
            telegramReady=_telegram_ready(),
            telegram="telegram" in targets,
            devices=[t for t in targets if t != "telegram"],
            records=[dict(r) for r in records],
        )

    @app.put("/api/notifications/{chat_id}")
    def update(chat_id: str, pref: Preference, auth=Depends(owner)):
        target, sealed = "telegram", None
        if pref.channel == "push":
            if pref.endpoint is not None or pref.enabled:
                try:
                    _endpoint(pref.endpoint or "")
                except ValueError:
                    raise HTTPException(
                        422, "This Push service is not supported"
                    ) from None
                target = hashlib.sha256(pref.endpoint.encode()).hexdigest()
            if pref.enabled:
                if not _public_key():
                    raise HTTPException(409, "Push is not configured")
                sealed = _seal(pref)
        elif pref.enabled and not _telegram_ready():
            raise HTTPException(409, "Telegram is not configured")
        with db.begin() as c:
            params = {"chat": chat_id, "target": target, "sub": sealed}
            if not c.execute(
                text("SELECT 1 FROM chats WHERE id=:chat"), params
            ).scalar():
                raise HTTPException(404, "Chat not found")
            if pref.enabled:
                c.execute(
                    text(
                        """INSERT INTO notification_targets(chat_id,target,subscription)
                    VALUES(:chat,:target,:sub) ON CONFLICT(chat_id,target)
                    DO UPDATE SET subscription=excluded.subscription"""
                    ),
                    params,
                )
            elif pref.channel == "push" and pref.endpoint is None:
                c.execute(
                    text(
                        "DELETE FROM notification_targets WHERE chat_id=:chat AND target!='telegram'"
                    ),
                    params,
                )
            else:
                c.execute(
                    text(
                        "DELETE FROM notification_targets WHERE chat_id=:chat AND target=:target"
                    ),
                    params,
                )
        return {"ok": True}


def _post(host, path, body, headers):
    # Single direct TLS request: no redirects, proxy environment, or URL logging.
    conn = HTTPSConnection(host, timeout=5)
    try:
        conn.request("POST", path, body=body, headers=headers)
        return conn.getresponse().status
    finally:
        conn.close()


def _send(target, sealed, status):
    if target == "telegram":
        if not _telegram_ready():
            return "failed"
        payload = {"chat_id": os.environ["TELEGRAM_CHAT_ID"], "text": MESSAGES[status]}
        code = _post(
            "api.telegram.org",
            "/bot" + os.environ["TELEGRAM_BOT_TOKEN"] + "/sendMessage",
            json.dumps(payload).encode(),
            {"Content-Type": "application/json"},
        )
    else:
        from pywebpush import WebPusher

        sub = json.loads(_cipher().decrypt(sealed.encode()))
        host, path = _endpoint(sub["endpoint"])
        headers = _vapid().sign(
            {"aud": "https://" + host, "sub": os.environ["VAPID_SUBJECT"]}
        )
        headers.update(
            {
                "TTL": "3600",
                "Content-Encoding": "aes128gcm",
                "Content-Type": "application/octet-stream",
            }
        )
        body = WebPusher(sub).encode(status.encode(), content_encoding="aes128gcm")[
            "body"
        ]
        code = _post(host, path, body, headers)
        if code in (404, 410):
            return "expired"
    return "sent" if 200 <= code < 300 else "failed"


def deliver(db, job_id, status):
    """Best effort; commit claims before network I/O. Never surface transport errors."""
    if status not in MESSAGES:
        return
    try:
        with db.begin() as c:
            rows = c.execute(
                text(
                    """SELECT t.* FROM notification_targets t JOIN jobs j ON j.chat_id=t.chat_id
                WHERE j.id=:job AND j.status=:status"""
                ),
                {"job": job_id, "status": status},
            ).all()
        for row in rows:
            params = {
                "job": job_id,
                "target": row.target,
                "chat": row.chat_id,
                "sub": row.subscription,
            }
            with db.begin() as c:
                if not c.execute(
                    text(
                        """INSERT INTO notification_deliveries(job_id,target,state)
                    SELECT :job,target,'pending' FROM notification_targets WHERE chat_id=:chat AND target=:target
                    ON CONFLICT(job_id,target) DO NOTHING RETURNING target"""
                    ),
                    params,
                ).scalar():
                    continue
            try:
                params["state"] = _send(row.target, row.subscription, status)
            except Exception:
                params["state"] = "failed"
            with db.begin() as c:
                c.execute(
                    text(
                        """UPDATE notification_deliveries SET state=:state
                    WHERE job_id=:job AND target=:target"""
                    ),
                    params,
                )
                if params["state"] == "expired":
                    c.execute(
                        text(
                            """DELETE FROM notification_targets WHERE chat_id=:chat
                        AND target=:target AND subscription=:sub"""
                        ),
                        params,
                    )
    except Exception:
        # A notification failure cannot change job state or expose request details.
        return


def deliver_event(db, chat_id, event):
    """RC4: best-effort push/telegram for platform events. Payload is a fixed
    status word only — no task text, commands or secrets ever leave."""
    if event not in MESSAGES or not chat_id:
        return
    try:
        with db.connect() as c:
            rows = c.execute(
                text("SELECT target,subscription FROM notification_targets WHERE chat_id=:chat"),
                {"chat": chat_id},
            ).all()
        for row in rows:
            try:
                state = _send(row.target, row.subscription, event)
            except Exception:
                state = "failed"
            if state == "expired":
                with db.begin() as c:
                    c.execute(
                        text("""DELETE FROM notification_targets
                            WHERE chat_id=:chat AND target=:target AND subscription=:sub"""),
                        {"chat": chat_id, "target": row.target, "sub": row.subscription},
                    )
    except Exception:
        return

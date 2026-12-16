"""Owner-only, one-shot Telegram approvals. No worker or automatic delivery."""

import hmac
import json
import os
import re
from datetime import timedelta
from http.client import HTTPSConnection
from typing import Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from spaces import query as q, require


def init(c):
    q(
        c,
        """CREATE TABLE IF NOT EXISTS approvals(
        id text PRIMARY KEY, chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        job_id text, body text NOT NULL, destination text NOT NULL, seal text NOT NULL,
        created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
        decided_at timestamptz, finished_at timestamptz,
        state text NOT NULL DEFAULT 'pending'
            CHECK (state IN ('pending','rejected','unknown','sent','failed'))
    )""",
    )
    q(
        c,
        "CREATE INDEX IF NOT EXISTS approvals_chat ON approvals(chat_id,created_at DESC)",
    )


def _config():
    token = os.getenv("TELEGRAM_BOT_TOKEN", "")
    dest = os.getenv("TELEGRAM_CHAT_ID", "")
    # Unlike generic status notifications, never send draft content to a group.
    if re.fullmatch(r"[0-9]+:[a-zA-Z0-9_-]+", token) and re.fullmatch(
        r"[1-9][0-9]{0,18}", dest
    ):
        return token, dest
    return None


def _seal(config, cid, aid, job, body, expires):
    # Binds the preview to both bot and recipient without storing the token.
    token, dest = config
    data = json.dumps(
        ["telegram-plain-v1", cid, aid, job, dest, body, expires.timestamp()]
    )
    return hmac.digest(token.encode(), data.encode(), "sha256").hex()


def _matches(config, row):
    return bool(
        config
        and config[1] == row.destination
        and hmac.compare_digest(
            row.seal,
            _seal(config, row.chat_id, row.id, row.job_id, row.body, row.expires_at),
        )
    )


def _job(c, cid, jid):
    result = q(
        c,
        """SELECT result FROM jobs WHERE id=:j AND chat_id=:cid
                 AND status='done' AND result<>''""",
        j=jid,
        cid=cid,
    ).scalar()
    if result is None:
        raise HTTPException(404, "Prepared reply not found.")
    return result


def create_draft(c, cid, body) -> str:
    """Insert into the caller's transaction. Never sends or enqueues a send."""
    return _create(c, cid, body, None)


def _create(c, cid, body, job):
    config = _config()
    if not config:
        raise HTTPException(409, "The personal Telegram chat is not configured on the server.")
    if (
        not isinstance(body, str)
        or not body.strip()
        or len(body) > 4096
        or re.search(
            r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]",
            body,
        )
        or config[0] in body
    ):
        raise HTTPException(
            422,
            "Check the text: 1 to 4,096 characters, without control codes or the bot token.",
        )
    # Serialize creation and the duplicate check within a chat.
    if not q(c, "SELECT 1 FROM chats WHERE id=:cid FOR UPDATE", cid=cid).first():
        raise HTTPException(404, "Chat not found.")
    if job is not None and body not in _job(c, cid, job):
        raise HTTPException(
            422, "Choose an exact fragment of the reply or create your own text."
        )
    now = q(c, "SELECT clock_timestamp()").scalar_one()
    count, duplicate = q(
        c,
        """SELECT count(*) FILTER (WHERE state='pending'),
        bool_or(destination=:dest AND body=:body) FROM approvals
        WHERE chat_id=:cid AND (state='unknown' OR (state='pending' AND expires_at>:now))""",
        dest=config[1],
        body=body,
        cid=cid,
        now=now,
    ).one()
    if duplicate:
        raise HTTPException(
            409,
            "This text is already awaiting a decision or the send result is unknown. Check the log and Telegram.",
        )
    if count >= 20:
        raise HTTPException(409, "First handle the pending requests (limit 20).")
    aid = uuid4().hex
    expires = now + timedelta(minutes=15)
    q(
        c,
        """INSERT INTO approvals(id,chat_id,job_id,body,destination,seal,created_at,expires_at)
        VALUES(:aid,:cid,:job,:body,:dest,:seal,:now,:expires)""",
        aid=aid,
        cid=cid,
        job=job,
        body=body,
        dest=config[1],
        now=now,
        expires=expires,
        seal=_seal(config, cid, aid, job, body, expires),
    )
    return aid


def _send(config, body):
    # Exactly one direct TLS request; never log the token-bearing path or response.
    token, dest = config
    payload = json.dumps(
        {"chat_id": dest, "text": body, "link_preview_options": {"is_disabled": True}}
    ).encode()
    conn = HTTPSConnection("api.telegram.org", timeout=8)
    try:
        conn.request(
            "POST",
            "/bot" + token + "/sendMessage",
            body=payload,
            headers={"Content-Type": "application/json"},
        )
        res = conn.getresponse()
        data = json.loads(res.read(65536))
        if res.status == 200 and data.get("ok") is True:
            message = data["result"]
            if str(message["chat"]["id"]) == dest and message["message_id"]:
                return "sent"
        if 400 <= res.status < 500 and data.get("ok") is False:
            return "failed"
        return "unknown"
    finally:
        conn.close()


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    body: str = Field(min_length=1, max_length=4096)
    job_id: Optional[str] = Field(
        None, min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$"
    )


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    seal: str = Field(pattern=r"^[0-9a-f]{64}$")
    consent: bool


def _claim(c, cid, aid, decision, config):
    row = q(
        c,
        "SELECT * FROM approvals WHERE chat_id=:cid AND id=:aid FOR UPDATE",
        cid=cid,
        aid=aid,
    ).first()
    if row is None:
        raise HTTPException(404, "Request not found.")
    if row.state != "pending" or not hmac.compare_digest(row.seal, decision.seal):
        raise HTTPException(
            409, "A decision has already been made or the version does not match. Refresh the log."
        )
    if decision.consent and not _matches(config, row):
        raise HTTPException(
            409, "Settings or the request have changed. Create a new request."
        )
    # Recheck time after waiting for the row lock. A committed approval is
    # already terminal, even on process death before/during the HTTP call.
    if not q(
        c,
        """UPDATE approvals SET decided_at=clock_timestamp(),state=:state
        WHERE id=:aid AND expires_at>clock_timestamp() RETURNING id""",
        aid=aid,
        state="unknown" if decision.consent else "rejected",
    ).first():
        raise HTTPException(409, "The approval period has expired.")
    return row.body


def install(app, db, owner):
    api = APIRouter(prefix="/api/approvals/{cid}", dependencies=[Depends(owner)])

    @api.get("")
    def listing(cid: str):
        config = _config()
        with db.connect() as c:
            require(c, cid)
            jobs = (
                q(
                    c,
                    """SELECT id,created_at,left(prompt,72) AS label FROM jobs
                WHERE chat_id=:cid AND status='done' AND result<>'' ORDER BY seq DESC LIMIT 30""",
                    cid=cid,
                )
                .mappings()
                .all()
            )
            rows = q(
                c,
                """WITH inbox AS (
                SELECT *,CASE WHEN state='pending' AND expires_at<=statement_timestamp()
                THEN 'expired' ELSE state END AS status FROM approvals WHERE chat_id=:cid)
                SELECT * FROM inbox ORDER BY (status='pending') DESC,created_at DESC LIMIT 50""",
                cid=cid,
            )
            records = []
            for row in rows:
                pending = row.status == "pending"
                records.append(
                    dict(
                        id=row.id,
                        job_id=row.job_id,
                        status=row.status,
                        destination=row.destination,
                        body=row.body,
                        created_at=row.created_at,
                        expires_at=row.expires_at,
                        decided_at=row.decided_at,
                        finished_at=row.finished_at,
                        seal=row.seal if pending else None,
                        can_send=pending and _matches(config, row),
                    )
                )
            return dict(
                destination=config[1] if config else None, jobs=jobs, records=records
            )

    @api.get("/jobs/{jid}")
    def source(cid: str, jid: str):
        with db.connect() as c:
            return {"body": _job(c, cid, jid)}

    @api.post("", status_code=201)
    def create(cid: str, draft: Draft):
        with db.begin() as c:
            return {"id": _create(c, cid, draft.body, draft.job_id)}

    @api.post("/{aid}/reject")
    def reject(cid: str, aid: str, decision: Decision):
        if decision.consent:
            raise HTTPException(422, "Consent is not required to reject.")
        with db.begin() as c:
            _claim(c, cid, aid, decision, None)
        return {"status": "rejected"}

    @api.post("/{aid}/confirm")
    def confirm(cid: str, aid: str, decision: Decision):
        if not decision.consent:
            raise HTTPException(422, "Explicit consent to send is required.")
        config = _config()
        with db.begin() as c:
            body = _claim(c, cid, aid, decision, config)
        # Reuse the checked tuple, never re-read an address from the environment.
        try:
            status = _send(config, body)
        except Exception:
            status = "unknown"
        with db.begin() as c:
            q(
                c,
                """UPDATE approvals SET state=:status,finished_at=clock_timestamp()
                WHERE id=:aid AND state='unknown'""",
                status=status,
                aid=aid,
            )
        return {"status": status}

    app.include_router(api)

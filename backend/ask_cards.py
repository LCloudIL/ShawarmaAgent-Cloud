"""Interactive UserAskCardView: structured clarifying cards embedded in assistant replies."""

from __future__ import annotations

import json
import re
from typing import Optional
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


_ASK_CARD_RE = re.compile(r"```ask-card\s*([\s\S]*?)```", re.I)


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS ask_cards (
            id text PRIMARY KEY,
            chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            job_id text REFERENCES jobs(id) ON DELETE CASCADE,
            question text NOT NULL,
            options_json jsonb NOT NULL DEFAULT '[]',
            multi_select boolean NOT NULL DEFAULT false,
            allow_custom boolean NOT NULL DEFAULT true,
            answer text NOT NULL DEFAULT '',
            status text NOT NULL DEFAULT 'pending',
            created_at timestamptz NOT NULL DEFAULT now()
        )""",
    )
    _q(c, "CREATE INDEX IF NOT EXISTS ask_cards_chat ON ask_cards(chat_id, created_at DESC)")


def _serialize(row) -> dict:
    opts = row.options_json if isinstance(row.options_json, list) else json.loads(row.options_json or "[]")
    return {
        "id": row.id,
        "chat_id": row.chat_id,
        "job_id": row.job_id,
        "question": row.question,
        "options": opts,
        "multi_select": bool(row.multi_select),
        "allow_custom": bool(row.allow_custom),
        "answer": row.answer,
        "status": row.status,
        "created_at": row.created_at.isoformat() if getattr(row, "created_at", None) else None,
    }


def extract_and_store(c, chat_id: str, job_id: str, reply_text: str) -> tuple[str, list[dict]]:
    """Parse ```ask-card {...}``` blocks from reply_text, store rows, return (cleaned_text, cards)."""
    if not reply_text or "```ask-card" not in reply_text.lower():
        return reply_text, []
    created = []

    def _replace(match):
        raw = match.group(1).strip()
        try:
            obj = json.loads(raw)
        except Exception:
            return match.group(0)
        if not isinstance(obj, dict) or not isinstance(obj.get("question"), str):
            return match.group(0)
        question = obj["question"].strip()[:400]
        raw_opts = obj.get("options") if isinstance(obj.get("options"), list) else []
        options = []
        for o in raw_opts[:8]:
            if isinstance(o, str) and o.strip():
                options.append({"label": o.strip()[:80], "description": ""})
            elif isinstance(o, dict) and str(o.get("label") or "").strip():
                options.append(
                    {
                        "label": str(o["label"]).strip()[:80],
                        "description": str(o.get("description") or "").strip()[:160],
                    }
                )
        if not question:
            return match.group(0)
        cid = uuid4().hex
        _q(
            c,
            """INSERT INTO ask_cards(id,chat_id,job_id,question,options_json,multi_select,allow_custom)
            VALUES(:id,:chat,:job,:q,:opts,:ms,:ac)""",
            id=cid,
            chat=chat_id,
            job=job_id,
            q=question,
            opts=json.dumps(options, ensure_ascii=False),
            ms=bool(obj.get("multi_select")),
            ac=bool(obj.get("allow_custom", True)),
        )
        row = _q(c, "SELECT * FROM ask_cards WHERE id=:id", id=cid).first()
        created.append(_serialize(row))
        return ""

    cleaned = _ASK_CARD_RE.sub(_replace, reply_text).strip()
    if not cleaned and created:
        cleaned = created[0]["question"]
    return cleaned, created


class AnswerPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    answer: str = Field(min_length=1, max_length=2000)


class CreateCardPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    chat_id: str = Field(min_length=1, max_length=64)
    job_id: Optional[str] = Field(default=None, max_length=64)
    question: str = Field(min_length=1, max_length=400)
    options: list[dict] = Field(default_factory=list, max_length=8)
    multi_select: bool = False
    allow_custom: bool = True


def install(app, db, owner):
    @app.get("/api/chats/{cid}/ask-cards")
    def api_list(cid: str, auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(
                c,
                "SELECT * FROM ask_cards WHERE chat_id=:cid ORDER BY created_at ASC",
                cid=cid,
            ).all()
            return {"cards": [_serialize(r) for r in rows]}

    @app.post("/api/ask-cards")
    def api_create(data: CreateCardPayload, auth=Depends(owner)):
        cid = uuid4().hex
        with db.begin() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:c", c=data.chat_id).scalar():
                raise HTTPException(404, "Чат не найден")
            _q(
                c,
                """INSERT INTO ask_cards(id,chat_id,job_id,question,options_json,multi_select,allow_custom)
                VALUES(:id,:chat,:job,:q,:opts,:ms,:ac)""",
                id=cid,
                chat=data.chat_id,
                job=data.job_id,
                q=data.question,
                opts=json.dumps(data.options, ensure_ascii=False),
                ms=data.multi_select,
                ac=data.allow_custom,
            )
            row = _q(c, "SELECT * FROM ask_cards WHERE id=:id", id=cid).first()
            return {"card": _serialize(row)}

    @app.post("/api/ask-cards/{card_id}/answer")
    def api_answer(card_id: str, data: AnswerPayload, auth=Depends(owner)):
        with db.begin() as c:
            row = _q(c, "SELECT * FROM ask_cards WHERE id=:id FOR UPDATE", id=card_id).first()
            if not row:
                raise HTTPException(404, "Карточка вопроса не найдена")
            _q(
                c,
                "UPDATE ask_cards SET answer=:a, status='answered' WHERE id=:id",
                a=data.answer,
                id=card_id,
            )
            updated = _q(c, "SELECT * FROM ask_cards WHERE id=:id", id=card_id).first()
            return {"card": _serialize(updated)}

"""SKILL.md importer (MinisSkills/Claude/OpenClaw), per-chat skills/memory toggles, and 1-tap MemoryWriteRevoker."""

from __future__ import annotations

import io
import json
import re
import zipfile
from typing import Literal, Optional
from uuid import uuid4

import yaml
from fastapi import Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


_FRONTMATTER_RE = re.compile(r"^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$")
_MEM_SAVE_RE = re.compile(r"```memory-save\s*([\s\S]*?)```", re.I)


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS chat_library_overrides (
            chat_id text REFERENCES chats(id) ON DELETE CASCADE,
            entry_id text NOT NULL,
            enabled boolean NOT NULL,
            PRIMARY KEY (chat_id, entry_id)
        )""",
    )
    if _q(c, "SELECT to_regclass('jobs')").scalar() is not None:
        _q(
            c,
            """CREATE TABLE IF NOT EXISTS memory_events (
                id text PRIMARY KEY,
                chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                job_id text REFERENCES jobs(id) ON DELETE CASCADE,
                entry_id text,
                title text NOT NULL,
                body text NOT NULL,
                action text NOT NULL DEFAULT 'created',
                reverted boolean NOT NULL DEFAULT false,
                created_at timestamptz NOT NULL DEFAULT now()
            )""",
        )
        _q(
            c,
            "CREATE INDEX IF NOT EXISTS memory_events_chat ON memory_events(chat_id, created_at DESC)",
        )


def parse_skill_md(raw_text: str, fallback_name: str = "Навык") -> dict:
    """Parse SKILL.md with optional YAML frontmatter (MinisSkills / Claude / OpenClaw)."""
    text_in = (raw_text or "").replace("\r\n", "\n").strip()
    if not text_in:
        raise HTTPException(422, "Пустой файл SKILL.md.")
    meta = {}
    body = text_in
    m = _FRONTMATTER_RE.match(text_in)
    if m:
        try:
            loaded = yaml.safe_load(m.group(1))
            if isinstance(loaded, dict):
                meta = loaded
        except Exception:
            meta = {}
        body = m.group(2).strip()
    title = str(meta.get("name") or meta.get("title") or fallback_name).strip()[:120]
    desc = str(meta.get("description") or "").strip()
    triggers = meta.get("triggers") or meta.get("tags") or []
    if isinstance(triggers, list):
        trig_str = ", ".join(str(x).strip() for x in triggers if str(x).strip())
    else:
        trig_str = str(triggers or "").strip()
    header_parts = []
    if desc:
        header_parts.append(f"Описание: {desc}")
    if trig_str:
        header_parts.append(f"Когда применять: {trig_str}")
    full_body = (
        ("\n".join(header_parts) + "\n\n" + body) if header_parts else body
    ).replace("\x00", "")[:16000]
    if not full_body.strip():
        raise HTTPException(422, "В SKILL.md отсутствует текст инструкций.")
    return {
        "title": title or "Навык",
        "body": full_body,
        "description": desc,
        "relevant": bool(triggers),
    }


def _insert_skill(c, parsed: dict, chat_id: Optional[str]) -> dict:
    eid = uuid4().hex
    row = (
        _q(
            c,
            """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant)
            VALUES(:id,:cid,'skill',:t,:b,true,:rel) RETURNING *""",
            id=eid,
            cid=chat_id,
            t=parsed["title"],
            b=parsed["body"],
            rel=parsed.get("relevant", False),
        )
        .mappings()
        .one()
    )
    out = dict(row)
    out["scope"] = "global" if out.pop("chat_id") is None else "chat"
    return out


def chat_overrides_map(c, chat_id: str) -> dict[str, bool]:
    if _q(c, "SELECT to_regclass('chat_library_overrides')").scalar() is None:
        return {}
    return {
        r.entry_id: bool(r.enabled)
        for r in _q(
            c,
            "SELECT entry_id, enabled FROM chat_library_overrides WHERE chat_id=:cid",
            cid=chat_id,
        ).all()
    }


def extract_memory_writes(c, chat_id: str, job_id: str, reply_text: str) -> tuple[str, list[dict]]:
    """Parse optional ```memory-save {"title":...,"body":...}``` blocks and record revocable events."""
    if not reply_text or "```memory-save" not in reply_text.lower():
        return reply_text, []
    events = []

    def _replace(match):
        raw = match.group(1).strip()
        try:
            obj = json.loads(raw)
        except Exception:
            return match.group(0)
        if not isinstance(obj, dict):
            return match.group(0)
        body = str(obj.get("body") or "").strip()[:4000]
        title = str(obj.get("title") or body[:48] or "Запись памяти").strip()[:120]
        if not body:
            return match.group(0)
        entry_id = uuid4().hex
        _q(
            c,
            """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant)
            VALUES(:id,:cid,'memory',:t,:b,true,false)""",
            id=entry_id,
            cid=None if obj.get("scope") == "global" else chat_id,
            t=title,
            b=body,
        )
        ev_id = uuid4().hex
        _q(
            c,
            """INSERT INTO memory_events(id,chat_id,job_id,entry_id,title,body,action)
            VALUES(:id,:cid,:jid,:eid,:t,:b,'created')""",
            id=ev_id,
            cid=chat_id,
            jid=job_id,
            eid=entry_id,
            t=title,
            b=body,
        )
        events.append(
            {
                "id": ev_id,
                "chat_id": chat_id,
                "job_id": job_id,
                "entry_id": entry_id,
                "title": title,
                "body": body,
                "reverted": False,
            }
        )
        return ""

    cleaned = _MEM_SAVE_RE.sub(_replace, reply_text).strip()
    return cleaned, events


class SkillMdPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(min_length=1, max_length=64000)
    filename: str = Field(default="SKILL.md", max_length=120)
    scope: Literal["global", "chat"] = "global"
    chat_id: Optional[str] = Field(default=None, max_length=64)


class ChatContextPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    overrides: dict[str, bool] = Field(default_factory=dict)


class RecordMemoryEventPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    chat_id: str = Field(min_length=1, max_length=64)
    job_id: Optional[str] = Field(default=None, max_length=64)
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=4000)
    scope: Literal["global", "chat"] = "global"


def install(app, db, owner):
    @app.post("/api/skills/import-md")
    def api_import_md(data: SkillMdPayload, auth=Depends(owner)):
        parsed = parse_skill_md(data.content, fallback_name=data.filename.removesuffix(".md"))
        target_chat = data.chat_id if data.scope == "chat" else None
        with db.begin() as c:
            if target_chat and not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=target_chat).scalar():
                raise HTTPException(422, "Чат не найден.")
            entry = _insert_skill(c, parsed, target_chat)
            return {"imported": 1, "entries": [entry]}

    @app.post("/api/skills/import-zip")
    async def api_import_zip(
        file: UploadFile = File(...),
        scope: str = "global",
        chat_id: Optional[str] = None,
        auth=Depends(owner),
    ):
        raw = await file.read(4 * 1024 * 1024)
        if not raw:
            raise HTTPException(422, "Пустой файл.")
        target_chat = chat_id if scope == "chat" else None
        imported = []
        with db.begin() as c:
            if target_chat and not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=target_chat).scalar():
                raise HTTPException(422, "Чат не найден.")
            if (file.filename or "").lower().endswith(".md"):
                parsed = parse_skill_md(
                    raw.decode("utf-8", errors="replace"),
                    fallback_name=(file.filename or "SKILL").removesuffix(".md"),
                )
                imported.append(_insert_skill(c, parsed, target_chat))
            else:
                try:
                    zf = zipfile.ZipFile(io.BytesIO(raw))
                except zipfile.BadZipFile:
                    raise HTTPException(422, "Ожидается файл .md или .zip с SKILL.md внутри.")
                with zf:
                    md_names = [
                        n
                        for n in zf.namelist()
                        if not n.startswith("__MACOSX/")
                        and (n.lower().endswith("/skill.md") or n.lower() == "skill.md")
                    ]
                    if not md_names:
                        md_names = [
                            n
                            for n in zf.namelist()
                            if not n.startswith("__MACOSX/") and n.lower().endswith(".md")
                        ]
                    for name in md_names[:20]:
                        content = zf.read(name).decode("utf-8", errors="replace")
                        folder = name.split("/")[-2] if "/" in name else name.removesuffix(".md")
                        parsed = parse_skill_md(content, fallback_name=folder or "Навык")
                        imported.append(_insert_skill(c, parsed, target_chat))
        if not imported:
            raise HTTPException(422, "В архиве не найдено ни одного файла SKILL.md.")
        return {"imported": len(imported), "entries": imported}

    @app.get("/api/chats/{cid}/context")
    def api_get_context(cid: str, auth=Depends(owner)):
        with db.connect() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=cid).scalar():
                raise HTTPException(404, "Чат не найден")
            overrides = chat_overrides_map(c, cid)
            rows = _q(
                c,
                """SELECT id, chat_id, kind, title, body, enabled, relevant
                FROM library_entries WHERE chat_id IS NULL OR chat_id=:cid
                ORDER BY kind DESC, updated DESC, id""",
                cid=cid,
            ).mappings()
            items = []
            for r in rows:
                item = dict(r)
                item["scope"] = "global" if item.pop("chat_id") is None else "chat"
                item["chat_enabled"] = overrides.get(item["id"], bool(item["enabled"]))
                item["overridden"] = item["id"] in overrides
                items.append(item)
            return {"items": items}

    @app.put("/api/chats/{cid}/context")
    def api_put_context(cid: str, data: ChatContextPayload, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=cid).scalar():
                raise HTTPException(404, "Чат не найден")
            valid_ids = {
                r.id
                for r in _q(
                    c,
                    "SELECT id FROM library_entries WHERE chat_id IS NULL OR chat_id=:cid",
                    cid=cid,
                ).all()
            }
            for eid, enabled in data.overrides.items():
                if eid not in valid_ids:
                    continue
                _q(
                    c,
                    """INSERT INTO chat_library_overrides(chat_id, entry_id, enabled)
                    VALUES(:cid, :eid, :en)
                    ON CONFLICT(chat_id, entry_id) DO UPDATE SET enabled=excluded.enabled""",
                    cid=cid,
                    eid=eid,
                    en=bool(enabled),
                )
            return {"ok": True}

    @app.get("/api/chats/{cid}/memory-events")
    def api_memory_events(cid: str, auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(
                c,
                "SELECT * FROM memory_events WHERE chat_id=:cid ORDER BY created_at DESC LIMIT 50",
                cid=cid,
            ).mappings()
            return {
                "events": [
                    {
                        **dict(r),
                        "created_at": r["created_at"].isoformat()
                        if r.get("created_at")
                        else None,
                    }
                    for r in rows
                ]
            }

    @app.post("/api/memory/events")
    def api_create_memory_event(data: RecordMemoryEventPayload, auth=Depends(owner)):
        entry_id = uuid4().hex
        ev_id = uuid4().hex
        with db.begin() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=data.chat_id).scalar():
                raise HTTPException(404, "Чат не найден")
            _q(
                c,
                """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant)
                VALUES(:id,:cid,'memory',:t,:b,true,false)""",
                id=entry_id,
                cid=None if data.scope == "global" else data.chat_id,
                t=data.title,
                b=data.body,
            )
            _q(
                c,
                """INSERT INTO memory_events(id,chat_id,job_id,entry_id,title,body,action)
                VALUES(:id,:cid,:jid,:eid,:t,:b,'created')""",
                id=ev_id,
                cid=data.chat_id,
                jid=data.job_id,
                eid=entry_id,
                t=data.title,
                b=data.body,
            )
            return {
                "event": {
                    "id": ev_id,
                    "chat_id": data.chat_id,
                    "job_id": data.job_id,
                    "entry_id": entry_id,
                    "title": data.title,
                    "body": data.body,
                    "reverted": False,
                }
            }

    @app.post("/api/memory/events/{event_id}/revert")
    def api_revert_memory_event(event_id: str, auth=Depends(owner)):
        with db.begin() as c:
            row = _q(
                c, "SELECT * FROM memory_events WHERE id=:id FOR UPDATE", id=event_id
            ).first()
            if not row:
                raise HTTPException(404, "Событие памяти не найдено")
            if not row.reverted and row.entry_id:
                _q(c, "DELETE FROM library_entries WHERE id=:eid", eid=row.entry_id)
                _q(
                    c,
                    "UPDATE memory_events SET reverted=true WHERE id=:id",
                    id=event_id,
                )
            return {"ok": True, "id": event_id, "reverted": True}

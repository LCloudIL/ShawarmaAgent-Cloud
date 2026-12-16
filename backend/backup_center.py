"""Categorized Backup & Restore Center in Settings (history, selective categories, restore)."""

from __future__ import annotations

import hashlib
import json
from typing import Literal
from uuid import uuid4

from fastapi import Depends, File, HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


ALL_CATEGORIES = (
    "chats",
    "memory",
    "skills",
    "soul",
    "providers_meta",
    "model_groups",
    "mcp_meta",
    "helper",
)


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS backup_snapshots (
            id text PRIMARY KEY,
            label text NOT NULL,
            categories jsonb NOT NULL DEFAULT '[]',
            size_bytes integer NOT NULL DEFAULT 0,
            sha256 text NOT NULL,
            payload_json text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now()
        )""",
    )


def _export_categories(c, categories: list[str]) -> dict:
    cats = [x for x in categories if x in ALL_CATEGORIES]
    data: dict = {"version": 2, "format": "shawarma-rc6-backup", "categories": cats}
    if "chats" in cats:
        chats = [
            dict(r)
            for r in _q(
                c,
                "SELECT id,title,instructions,use_memory,use_history FROM chats ORDER BY updated DESC",
            ).mappings()
        ]
        jobs = [
            {
                "id": r["id"],
                "chat_id": r["chat_id"],
                "prompt": r["prompt"],
                "status": r["status"],
                "result": r["result"],
                "thinking": r.get("thinking") or "",
            }
            for r in _q(
                c,
                "SELECT id,chat_id,prompt,status,result,thinking FROM jobs WHERE status='done' ORDER BY seq ASC",
            ).mappings()
        ]
        data["chats"] = chats
        data["jobs"] = jobs
    if "memory" in cats:
        data["memory"] = [
            dict(r)
            for r in _q(
                c,
                "SELECT id,chat_id,title,body,enabled,relevant FROM library_entries WHERE kind='memory' ORDER BY updated DESC",
            ).mappings()
        ]
    if "skills" in cats:
        data["skills"] = [
            dict(r)
            for r in _q(
                c,
                "SELECT id,chat_id,title,body,enabled,relevant FROM library_entries WHERE kind='skill' ORDER BY updated DESC",
            ).mappings()
        ]
    if "soul" in cats:
        row = _q(
            c, "SELECT enabled,preset,name,persona,tone,rules,language FROM soul_profile WHERE id=1"
        ).mappings().first()
        data["soul"] = dict(row) if row else None
    if "providers_meta" in cats:
        # Never export plaintext API keys in unencrypted JSON snapshot — only non-secret config!
        data["providers_meta"] = [
            dict(r)
            for r in _q(
                c,
                "SELECT id,name,kind,base_url,model,prompt_cache,api_format,append_v1,is_default FROM provider_connections ORDER BY updated DESC",
            ).mappings()
        ]
    if "model_groups" in cats:
        data["model_groups"] = [
            {
                "id": r["id"],
                "name": r["name"],
                "members": r["members"],
                "vision_fallback": bool(r["vision_fallback"]),
                "is_default": bool(r["is_default"]),
            }
            for r in _q(
                c,
                "SELECT id,name,members,vision_fallback,is_default FROM model_groups",
            ).mappings()
        ]
    if "mcp_meta" in cats:
        data["mcp_meta"] = [
            {
                "id": r["id"],
                "name": r["name"],
                "url": r["url"],
                "transport": r["transport"],
                "enabled": bool(r["enabled"]),
            }
            for r in _q(
                c,
                "SELECT id,name,url,transport,enabled FROM mcp_servers",
            ).mappings()
        ]
    if "helper" in cats:
        row = _q(
            c,
            "SELECT provider_id,model,auto_title,auto_compact,compact_threshold FROM helper_settings WHERE id=1",
        ).mappings().first()
        data["helper"] = dict(row) if row else None
    return data


def _restore_payload(c, payload: dict) -> dict:
    if not isinstance(payload, dict) or payload.get("format") != "shawarma-rc6-backup":
        raise HTTPException(422, "Unknown backup snapshot format.")
    counts = {}
    if isinstance(payload.get("chats"), list):
        n = 0
        for ch in payload["chats"]:
            _q(
                c,
                """INSERT INTO chats(id,title,instructions,use_memory,use_history)
                VALUES(:id,:t,:i,:m,:h) ON CONFLICT(id) DO UPDATE SET title=excluded.title,
                instructions=excluded.instructions""",
                id=ch["id"],
                t=str(ch.get("title") or "Chat")[:64],
                i=str(ch.get("instructions") or "")[:6000],
                m=bool(ch.get("use_memory", True)),
                h=bool(ch.get("use_history", True)),
            )
            n += 1
        counts["chats"] = n
    if isinstance(payload.get("jobs"), list):
        n = 0
        for j in payload["jobs"]:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=j.get("chat_id")).scalar():
                continue
            _q(
                c,
                """INSERT INTO jobs(id,chat_id,prompt,status,result,thinking)
                VALUES(:id,:cid,:p,:s,:r,:th) ON CONFLICT(id) DO NOTHING""",
                id=j["id"],
                cid=j["chat_id"],
                p=str(j.get("prompt") or ""),
                s=str(j.get("status") or "done"),
                r=str(j.get("result") or ""),
                th=str(j.get("thinking") or ""),
            )
            n += 1
        counts["messages"] = n
    for kind in ("memory", "skills"):
        if isinstance(payload.get(kind), list):
            db_kind = "memory" if kind == "memory" else "skill"
            n = 0
            for item in payload[kind]:
                cid = item.get("chat_id")
                if cid and not _q(c, "SELECT 1 FROM chats WHERE id=:c", c=cid).scalar():
                    cid = None
                _q(
                    c,
                    """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant)
                    VALUES(:id,:cid,:k,:t,:b,:en,:rel)
                    ON CONFLICT(id) DO UPDATE SET title=excluded.title, body=excluded.body, enabled=excluded.enabled""",
                    id=item.get("id") or uuid4().hex,
                    cid=cid,
                    k=db_kind,
                    t=str(item.get("title") or "Entry")[:120],
                    b=str(item.get("body") or "")[:16000],
                    en=bool(item.get("enabled", True)),
                    rel=bool(item.get("relevant", False)),
                )
                n += 1
            counts[kind] = n
    if isinstance(payload.get("soul"), dict):
        s = payload["soul"]
        _q(
            c,
            """INSERT INTO soul_profile(id,enabled,preset,name,persona,tone,rules,language,updated)
            VALUES(1,:en,:pr,:nm,:pe,:tn,:ru,:lg,now())
            ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, preset=excluded.preset,
            name=excluded.name, persona=excluded.persona, tone=excluded.tone,
            rules=excluded.rules, language=excluded.language, updated=now()""",
            en=bool(s.get("enabled")),
            pr=str(s.get("preset") or "custom")[:32],
            nm=str(s.get("name") or "ShawarmaAgent")[:64],
            pe=str(s.get("persona") or "")[:2000],
            tn=str(s.get("tone") or "")[:1000],
            ru=str(s.get("rules") or "")[:4000],
            lg=str(s.get("language") or "English")[:40],
        )
        counts["soul"] = 1
    if isinstance(payload.get("mcp_meta"), list):
        n = 0
        for m in payload["mcp_meta"]:
            _q(
                c,
                """INSERT INTO mcp_servers(id,name,url,transport,headers_enc,enabled)
                VALUES(:id,:n,:u,:tr,'',:en) ON CONFLICT(id) DO NOTHING""",
                id=m.get("id") or uuid4().hex,
                n=str(m.get("name") or "MCP")[:80],
                u=str(m.get("url") or ""),
                tr=str(m.get("transport") or "streamable_http"),
                en=bool(m.get("enabled", True)),
            )
            n += 1
        counts["mcp_meta"] = n
    return counts


class CreateBackupPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(default="Settings snapshot", min_length=1, max_length=80)
    categories: list[
        Literal[
            "chats",
            "memory",
            "skills",
            "soul",
            "providers_meta",
            "model_groups",
            "mcp_meta",
            "helper",
        ]
    ] = Field(default_factory=lambda: list(ALL_CATEGORIES), min_length=1)


def _meta_row(row) -> dict:
    cats = row.categories if isinstance(row.categories, list) else json.loads(row.categories or "[]")
    return {
        "id": row.id,
        "label": row.label,
        "categories": cats,
        "size_bytes": int(row.size_bytes),
        "sha256": row.sha256,
        "created_at": row.created_at.isoformat() if getattr(row, "created_at", None) else None,
    }


def install(app, db, owner):
    @app.get("/api/backups")
    def api_list(auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(
                c,
                "SELECT id,label,categories,size_bytes,sha256,created_at FROM backup_snapshots ORDER BY created_at DESC LIMIT 30",
            ).all()
            return {"backups": [_meta_row(r) for r in rows], "categories": list(ALL_CATEGORIES)}

    @app.post("/api/backups/create")
    def api_create(data: CreateBackupPayload, auth=Depends(owner)):
        bid = uuid4().hex
        with db.begin() as c:
            exported = _export_categories(c, list(data.categories))
            raw = json.dumps(exported, ensure_ascii=False, indent=2)
            raw_bytes = raw.encode("utf-8")
            sha = hashlib.sha256(raw_bytes).hexdigest()
            _q(
                c,
                """INSERT INTO backup_snapshots(id,label,categories,size_bytes,sha256,payload_json)
                VALUES(:id,:lb,:cats,:sz,:sha,:pj)""",
                id=bid,
                lb=data.label,
                cats=json.dumps(list(data.categories)),
                sz=len(raw_bytes),
                sha=sha,
                pj=raw,
            )
            row = _q(
                c,
                "SELECT id,label,categories,size_bytes,sha256,created_at FROM backup_snapshots WHERE id=:id",
                id=bid,
            ).first()
            return {"backup": _meta_row(row)}

    @app.get("/api/backups/{bid}/download")
    def api_download(bid: str, auth=Depends(owner)):
        with db.connect() as c:
            row = _q(
                c, "SELECT label, payload_json FROM backup_snapshots WHERE id=:id", id=bid
            ).first()
            if not row:
                raise HTTPException(404, "Snapshot not found")
            return Response(
                content=row.payload_json.encode("utf-8"),
                media_type="application/json",
                headers={
                    "Content-Disposition": f'attachment; filename="shawarma-backup-{bid[:8]}.json"'
                },
            )

    @app.post("/api/backups/{bid}/restore")
    def api_restore_existing(bid: str, auth=Depends(owner)):
        with db.begin() as c:
            row = _q(
                c, "SELECT payload_json FROM backup_snapshots WHERE id=:id", id=bid
            ).first()
            if not row:
                raise HTTPException(404, "Snapshot not found")
            counts = _restore_payload(c, json.loads(row.payload_json))
            return {"ok": True, "restored": counts}

    @app.post("/api/backups/restore-upload")
    async def api_restore_upload(file: UploadFile = File(...), auth=Depends(owner)):
        raw = await file.read(16 * 1024 * 1024)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            raise HTTPException(422, "A ShawarmaAgentCLOUD snapshot JSON file is expected.")
        with db.begin() as c:
            counts = _restore_payload(c, payload)
        return {"ok": True, "restored": counts}

    @app.delete("/api/backups/{bid}")
    def api_delete(bid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "DELETE FROM backup_snapshots WHERE id=:id", id=bid).rowcount:
                raise HTTPException(404, "Snapshot not found")
            return {"ok": True}

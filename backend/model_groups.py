"""Model Groups with ordered automatic fallback and VisionGroupResolver."""

from __future__ import annotations

import json
from typing import Optional
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import provider, provider_vault
else:
    import provider, provider_vault


def _q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS model_groups (
            id text PRIMARY KEY,
            name text NOT NULL,
            members jsonb NOT NULL DEFAULT '[]',
            vision_fallback boolean NOT NULL DEFAULT true,
            is_default boolean NOT NULL DEFAULT false,
            updated timestamptz NOT NULL DEFAULT now()
        )""",
    )


class GroupMember(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider_id: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=160)
    label: str = Field(default="", max_length=80)


class GroupPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=64)
    members: list[GroupMember] = Field(min_length=1, max_length=12)
    vision_fallback: bool = True
    is_default: bool = False


def _serialize(row) -> dict:
    members = row.members if isinstance(row.members, list) else json.loads(row.members or "[]")
    return {
        "id": row.id,
        "name": row.name,
        "members": members,
        "vision_fallback": bool(row.vision_fallback),
        "is_default": bool(row.is_default),
        "updated": row.updated.isoformat() if getattr(row, "updated", None) else None,
    }


def list_groups(c) -> list[dict]:
    rows = _q(
        c,
        "SELECT id,name,members,vision_fallback,is_default,updated FROM model_groups ORDER BY is_default DESC, updated DESC, id",
    ).all()
    return [_serialize(r) for r in rows]


def get_group(c, group_id: str) -> Optional[dict]:
    row = _q(
        c,
        "SELECT id,name,members,vision_fallback,is_default,updated FROM model_groups WHERE id=:id",
        id=group_id,
    ).first()
    return _serialize(row) if row else None


def _has_image(messages: list) -> bool:
    return any(isinstance(m, dict) and bool(m.get("image")) for m in (messages or []))


def _supports_vision(c, member: dict) -> bool:
    pid = member.get("provider_id", "")
    mid = member.get("model", "")
    row = _q(
        c,
        "SELECT input_modalities FROM provider_models WHERE provider_id=:pid AND model_id=:mid",
        pid=pid,
        mid=mid,
    ).first()
    if row and row.input_modalities:
        mods = row.input_modalities
        if isinstance(mods, str):
            try:
                mods = json.loads(mods)
            except Exception:
                mods = []
        if isinstance(mods, list):
            return "image" in mods
    meta = provider.infer_model_meta(mid)
    return "image" in (meta.get("input") or [])


def resolve_candidates(c, group: dict, messages: list) -> tuple[list[dict], bool]:
    """Order group members, prioritizing vision-capable models if images are attached."""
    members = list(group.get("members") or [])
    if not members:
        return [], False
    if group.get("vision_fallback") and _has_image(messages):
        if not _supports_vision(c, members[0]):
            vision_first = [m for m in members if _supports_vision(c, m)]
            rest = [m for m in members if m not in vision_first]
            if vision_first:
                return vision_first + rest, True
    return members, False


def generate_for_group(
    db,
    group_id: str,
    messages: list,
    *,
    progress=None,
    thinking_progress=None,
    thinking_level: str = "off",
) -> tuple[provider.Reply, dict]:
    """Try each model in the group in order; fall back automatically on provider failures."""
    with db.connect() as c:
        group = get_group(c, group_id)
        if not group:
            raise provider.ProviderError("Группа моделей не найдена.")
        candidates, vision_rerouted = resolve_candidates(c, group, messages)
        resolved = []
        for m in candidates:
            conn = provider_vault.get_decrypted(c, m["provider_id"])
            if conn:
                resolved.append((m, conn))
    if not resolved:
        raise provider.ProviderError("В группе нет доступных подключений провайдеров.")

    errors = []
    for idx, (member, conn) in enumerate(resolved):
        active_conn = conn
        if active_conn.get("auth_type") == "oauth":
            try:
                import oauth as oauth_mod

                active_conn = oauth_mod.refresh(db, active_conn)
            except Exception:
                pass
        try:
            reply = provider.generate_connection(
                active_conn,
                messages,
                model=member["model"],
                progress=progress,
                thinking_progress=thinking_progress,
                thinking_level=thinking_level,
                retries=False,
            )
            info = {
                "group_id": group["id"],
                "group_name": group["name"],
                "provider_id": member["provider_id"],
                "provider_name": active_conn.get("name") or active_conn.get("kind"),
                "model": member["model"],
                "attempt": idx + 1,
                "fallback_used": idx > 0,
                "vision_rerouted": vision_rerouted and idx == 0,
                "skipped_errors": errors,
            }
            if isinstance(reply, provider.Reply):
                reply.meta.update(info)
            return reply, info
        except Exception as exc:
            errors.append(
                {
                    "provider_id": member["provider_id"],
                    "model": member["model"],
                    "error": str(exc)[:180],
                }
            )
            continue

    summary = "; ".join(f"{e['model']}: {e['error']}" for e in errors[:3])
    raise provider.ProviderError(f"Все модели в группе «{group['name']}» недоступны ({summary})")


def install(app, db, owner):
    @app.get("/api/model-groups")
    def api_list(auth=Depends(owner)):
        with db.connect() as c:
            return {"groups": list_groups(c)}

    @app.post("/api/model-groups")
    def api_create(data: GroupPayload, auth=Depends(owner)):
        gid = uuid4().hex
        members = [m.model_dump() for m in data.members]
        with db.begin() as c:
            for m in members:
                if not provider_vault.get_public(c, m["provider_id"]):
                    raise HTTPException(422, f"Провайдер {m['provider_id']} не найден.")
            if data.is_default:
                _q(c, "UPDATE model_groups SET is_default=false")
            _q(
                c,
                """INSERT INTO model_groups(id,name,members,vision_fallback,is_default)
                VALUES(:id,:name,:members,:vf,:is_def)""",
                id=gid,
                name=data.name,
                members=json.dumps(members, ensure_ascii=False),
                vf=data.vision_fallback,
                is_def=data.is_default,
            )
            return {"group": get_group(c, gid)}

    @app.put("/api/model-groups/{gid}")
    def api_update(gid: str, data: GroupPayload, auth=Depends(owner)):
        members = [m.model_dump() for m in data.members]
        with db.begin() as c:
            if not get_group(c, gid):
                raise HTTPException(404, "Группа не найдена")
            for m in members:
                if not provider_vault.get_public(c, m["provider_id"]):
                    raise HTTPException(422, f"Провайдер {m['provider_id']} не найден.")
            if data.is_default:
                _q(c, "UPDATE model_groups SET is_default=false WHERE id<>:id", id=gid)
            _q(
                c,
                """UPDATE model_groups SET name=:name, members=:members,
                vision_fallback=:vf, is_default=:is_def, updated=now() WHERE id=:id""",
                id=gid,
                name=data.name,
                members=json.dumps(members, ensure_ascii=False),
                vf=data.vision_fallback,
                is_def=data.is_default,
            )
            return {"group": get_group(c, gid)}

    @app.post("/api/model-groups/{gid}/default")
    def api_set_default(gid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not get_group(c, gid):
                raise HTTPException(404, "Группа не найдена")
            _q(c, "UPDATE model_groups SET is_default=false")
            _q(c, "UPDATE model_groups SET is_default=true, updated=now() WHERE id=:id", id=gid)
            return {"ok": True}

    @app.delete("/api/model-groups/{gid}")
    def api_delete(gid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "DELETE FROM model_groups WHERE id=:id", id=gid).rowcount:
                raise HTTPException(404, "Группа не найдена")
            return {"ok": True}

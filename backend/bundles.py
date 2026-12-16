"""Chat-local skill snapshots. Only explicit activation writes enabled library text."""

import json
import re
from typing import Literal, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import text

import library


def _run(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    _run(
        c,
        """CREATE TABLE IF NOT EXISTS skill_bundles (
        id text PRIMARY KEY, chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        head integer NOT NULL DEFAULT 1 CHECK (head BETWEEN 1 AND 100),
        entry_id text UNIQUE REFERENCES library_entries(id) ON DELETE SET NULL,
        published integer
    )""",
    )
    _run(c, "CREATE INDEX IF NOT EXISTS skill_bundles_chat ON skill_bundles(chat_id)")
    _run(
        c,
        """CREATE TABLE IF NOT EXISTS skill_bundle_versions (
        bundle_id text NOT NULL REFERENCES skill_bundles(id) ON DELETE CASCADE,
        revision integer NOT NULL, payload jsonb NOT NULL, restored_from integer,
        created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(bundle_id, revision)
    )""",
    )


class Resource(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=8000)


class Package(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    format: Literal["pebble-skill-1"]
    title: str = Field(min_length=1, max_length=120)
    files: list[Resource] = Field(min_length=1, max_length=9)

    def render(self):
        return "\n\n".join(f"## {f.name}\n{f.text}" for f in self.files).strip()

    @model_validator(mode="after")
    def validate_contents(self):
        self.title = self.title.strip()
        if not self.title or not self.title.isprintable():
            raise ValueError("Enter a one-line name.")
        seen = set()
        for i, f in enumerate(self.files):
            if not i:
                if f.name != "SKILL.md":
                    raise ValueError("The first file must be SKILL.md.")
            elif not re.fullmatch(r"references/[A-Za-z0-9_-]{1,60}\.(md|txt)", f.name):
                raise ValueError(
                    "Only references/name.md or .txt are allowed (Latin letters, digits, _ and -)."
                )
            if f.name.lower() in seen:
                raise ValueError("File names must be distinct.")
            seen.add(f.name.lower())
            if i and len(f.text) > 4000:
                raise ValueError("A reference file must be at most 4,000 characters.")
            if not f.text.strip() or re.search(
                r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]",
                f.text,
            ):
                raise ValueError("Non-empty text without control characters is required.")
        if len(self.render()) > 9000:
            raise ValueError(
                "Shorten the bundle to 9,000 characters including file headers."
            )
        return self


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate keys")
    return obj


async def _read(request: Request):
    # Bound the bytes before parsing; no archive extraction, paths or remote loads.
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 131072:
            raise HTTPException(413, "The bundle is larger than 128 KiB.")
        data.extend(chunk)
    try:
        raw = json.loads(data.decode("utf-8-sig"), object_pairs_hook=_unique)
        return Package.model_validate(raw)
    except (ValueError, RecursionError) as exc:
        if isinstance(exc, ValidationError):
            error = exc.errors(include_input=False, include_context=False)[0]
            if error["type"] == "value_error":
                raise HTTPException(
                    422, error["msg"].removeprefix("Value error, ")
                ) from None
        raise HTTPException(
            422,
            "A UTF-8 pebble-skill-1 JSON is required: a name, SKILL.md, and up to 8 reference files.",
        ) from None


def _get(c, cid, bid, base=None):
    if not re.fullmatch(r"[a-f0-9]{32}", bid):
        raise HTTPException(404, "Bundle not found.")
    row = (
        _run(
            c,
            """SELECT * FROM skill_bundles WHERE chat_id=:cid AND id=:bid"""
            + (" FOR SHARE" if base is None else " FOR UPDATE"),
            cid=cid,
            bid=bid,
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(404, "Bundle not found.")
    if base is not None and base != row["head"]:
        raise HTTPException(409, "The bundle has changed. Open it again.")
    return row


def _snapshot(c, bid, rev):
    data = _run(
        c,
        "SELECT payload FROM skill_bundle_versions WHERE bundle_id=:bid AND revision=:rev",
        bid=bid,
        rev=rev,
    ).scalar_one_or_none()
    if data is None:
        raise HTTPException(404, "Version not found.")
    return Package.model_validate(data)


def _append(c, bid, rev, data, source=None):
    if rev > 100:
        raise HTTPException(
            409, "There are already 100 versions. Export and import the bundle as a new one."
        )
    _run(
        c,
        """INSERT INTO skill_bundle_versions(bundle_id,revision,payload,restored_from)
        VALUES (:bid,:rev,CAST(:data AS jsonb),:source)""",
        bid=bid,
        rev=rev,
        data=data.model_dump_json(),
        source=source,
    )
    _run(c, "UPDATE skill_bundles SET head=:rev WHERE id=:bid", bid=bid, rev=rev)


# A library edit or scope change makes the copy independent. Never overwrite it.
_JOIN = """ FROM skill_bundles b
    JOIN skill_bundle_versions v ON v.bundle_id=b.id AND v.revision=b.head
    LEFT JOIN library_entries e ON e.id=b.entry_id AND e.chat_id=b.chat_id
    LEFT JOIN skill_bundle_versions p ON p.bundle_id=b.id AND p.revision=b.published
    WHERE b.chat_id=:cid"""
_SELECT = (
    """SELECT b.id, b.head, v.payload->>'title' AS title, v.created,
    jsonb_array_length(v.payload->'files') AS count, b.published,
    e.enabled, e.title AS copy_title, e.body, e.kind, e.relevant, p.payload"""
    + _JOIN
)


def _summary(row):
    info = {k: row[k] for k in ("id", "head", "title", "created", "count")}
    linked = False
    if row["kind"] == "skill" and row["relevant"] and row["payload"]:
        pkg = Package.model_validate(row["payload"])
        linked = row["copy_title"] == pkg.title and row["body"] == pkg.render()
    return dict(
        info,
        published=row["published"] if linked else None,
        enabled=bool(linked and row["enabled"]),
        detached=bool(row["published"] and not linked),
    )


def _info(c, cid, bid):
    return _summary(
        _run(c, _SELECT + " AND b.id=:bid", cid=cid, bid=bid).mappings().one()
    )


def _detail(c, cid, bid, rev=None):
    info = _info(c, cid, bid)
    history = (
        _run(
            c,
            """SELECT revision, created, restored_from, payload->>'title' AS title
        FROM skill_bundle_versions WHERE bundle_id=:bid ORDER BY revision DESC""",
            bid=bid,
        )
        .mappings()
        .all()
    )
    return dict(
        info,
        history=history,
        revision=rev or info["head"],
        package=_snapshot(c, bid, rev or info["head"]),
    )


def install(app, db, owner):
    api = APIRouter(prefix="/api/bundles", dependencies=[Depends(owner)])

    def current(
        chat_id: str = Query(..., min_length=1, max_length=128, pattern=r"^[^\x00]+$")
    ):
        return chat_id

    @api.get("")
    def browse(cid=Depends(current)):
        with db.connect() as c:
            return [
                _summary(r)
                for r in _run(
                    c, _SELECT + " ORDER BY v.created DESC,b.id", cid=cid
                ).mappings()
            ]

    @api.post("", status_code=201)
    @api.post("/import", status_code=201)
    def create(cid=Depends(current), data=Depends(_read)):
        with db.begin() as c:
            if not _run(
                c, "SELECT id FROM chats WHERE id=:cid FOR UPDATE", cid=cid
            ).first():
                raise HTTPException(404, "Chat not found.")
            if (
                _run(
                    c, "SELECT count(*) FROM skill_bundles WHERE chat_id=:cid", cid=cid
                ).scalar_one()
                >= 50
            ):
                raise HTTPException(409, "At most 50 bundles per chat.")
            bid = uuid4().hex
            _run(
                c,
                "INSERT INTO skill_bundles(id,chat_id) VALUES(:bid,:cid)",
                bid=bid,
                cid=cid,
            )
            _append(c, bid, 1, data)
            return _detail(c, cid, bid)

    @api.get("/{bid}")
    def detail(
        bid: str,
        revision: Optional[int] = Query(None, ge=1, le=100),
        cid=Depends(current),
    ):
        with db.begin() as c:
            _get(c, cid, bid)
            return _detail(c, cid, bid, revision)

    @api.get("/{bid}/export")
    def export(
        bid: str,
        revision: Optional[int] = Query(None, ge=1, le=100),
        cid=Depends(current),
    ):
        with db.begin() as c:
            row = _get(c, cid, bid)
            return _snapshot(c, bid, revision or row["head"])

    @api.put("/{bid}")
    def update(bid: str, base: int, cid=Depends(current), data=Depends(_read)):
        with db.begin() as c:
            _get(c, cid, bid, base)
            _append(c, bid, base + 1, data)
            return _detail(c, cid, bid)

    @api.post("/{bid}/rollback")
    def rollback(
        bid: str,
        base: int,
        revision: int = Query(..., ge=1, le=100),
        cid=Depends(current),
    ):
        with db.begin() as c:
            _get(c, cid, bid, base)
            if revision >= base:
                raise HTTPException(422, "Choose an earlier version.")
            _append(c, bid, base + 1, _snapshot(c, bid, revision), revision)
            return _detail(c, cid, bid)

    @api.post("/{bid}/activate")
    def activate(bid: str, base: int, cid=Depends(current)):
        with db.begin() as c:
            _run(c, library._LOCK)
            row = _get(c, cid, bid, base)
            data = _snapshot(c, bid, base)
            entry = library.Entry(
                kind="skill",
                title=data.title,
                body=data.render(),
                scope="chat",
                enabled=True,
                relevant=True,
            )
            if _info(c, cid, bid)["published"]:
                eid = row["entry_id"]
                _run(
                    c,
                    """UPDATE library_entries SET title=:title,body=:body,enabled=true,updated=now()
                    WHERE id=:eid AND chat_id=:cid""",
                    eid=eid,
                    cid=cid,
                    title=entry.title,
                    body=entry.body,
                )
            else:
                library._room(c, cid, 1)
                eid = library._insert(c, entry, cid)["id"]
            _run(
                c,
                "UPDATE skill_bundles SET entry_id=:eid,published=head WHERE id=:bid",
                eid=eid,
                bid=bid,
            )
            return _detail(c, cid, bid)

    @api.post("/{bid}/deactivate")
    def deactivate(bid: str, base: int, cid=Depends(current)):
        with db.begin() as c:
            _run(c, library._LOCK)
            row = _get(c, cid, bid, base)
            if _info(c, cid, bid)["published"]:
                _run(
                    c,
                    "UPDATE library_entries SET enabled=false,updated=now() WHERE id=:eid AND chat_id=:cid",
                    eid=row["entry_id"],
                    cid=cid,
                )
            return _detail(c, cid, bid)

    @api.delete("/{bid}", status_code=204)
    def delete(bid: str, base: int, cid=Depends(current)):
        with db.begin() as c:
            _run(c, library._LOCK)
            row = _get(c, cid, bid, base)
            linked = _info(c, cid, bid)["published"]
            _run(c, "DELETE FROM skill_bundles WHERE id=:bid", bid=bid)
            if linked:
                _run(
                    c,
                    "DELETE FROM library_entries WHERE id=:eid AND chat_id=:cid",
                    eid=row["entry_id"],
                    cid=cid,
                )
        return Response(status_code=204)

    app.include_router(api)

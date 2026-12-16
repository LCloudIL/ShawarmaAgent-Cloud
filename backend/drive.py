"""Owner-only document manager. Live bytes stay in space_files, never mirrored."""

import base64
import json
from datetime import datetime, timezone
from uuid import uuid4
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

import lab
import spaces
from spaces import query as q

EDIT_LIMIT = 100_000  # bytes; never edit just a truncated preview
VERSIONS = 5
MAX_DEPTH = 8
TRASH_COUNT = 50
TRASH_BYTES = 25 * 1024**2
TEXT = {"txt", "md", "csv", "json"}
STALE = "The data has changed. Refresh the list and repeat the action."


def init(c):
    for sql in (
        """CREATE TABLE IF NOT EXISTS drive_folders(
        id text PRIMARY KEY, chat_id text NOT NULL REFERENCES chats ON DELETE CASCADE,
        name text NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS drive_folder_chat ON drive_folders(chat_id)",
        # Old folders remain at the root. NO ACTION allows a whole chat to be
        # deleted in one statement, but not a single non-empty parent.
        """ALTER TABLE drive_folders ADD COLUMN IF NOT EXISTS parent text
        REFERENCES drive_folders(id) CHECK (parent <> id)""",
        """ALTER TABLE space_files ADD COLUMN IF NOT EXISTS drive_folder text
        REFERENCES drive_folders ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS drive_history text NOT NULL DEFAULT '[]'""",
        """CREATE TABLE IF NOT EXISTS drive_trash(
        id text PRIMARY KEY, chat_id text NOT NULL REFERENCES chats ON DELETE CASCADE,
        name text NOT NULL, body bytea NOT NULL, preview text NOT NULL,
        drive_folder text REFERENCES drive_folders ON DELETE SET NULL,
        drive_history text NOT NULL, created_at timestamptz,
        deleted_at timestamptz NOT NULL DEFAULT now())""",
    ):
        q(c, sql)


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Stamp(Input):
    rev: str = Field(pattern=r"^[0-9]{1,10}$")


class Parent(Input):
    parent: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class NewFolder(Parent):
    name: str = Field(min_length=1, max_length=60)


class RenameFolder(Parent, Stamp):
    name: Optional[str] = Field(default=None, min_length=1, max_length=60)


class Named(Input):
    name: str = Field(min_length=1, max_length=120)
    folder: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class NewText(Named):
    text: str = Field(min_length=1, max_length=EDIT_LIMIT)


class Change(Stamp):
    text: str = Field(min_length=1, max_length=EDIT_LIMIT)


class Destination(Named, Stamp):
    chat: str = Field(min_length=1, max_length=64)


class Recover(Stamp):
    name: str = Field(min_length=1, max_length=120)


class Import(Named, lab.Version):
    source: str = Field(min_length=1, max_length=64)


class Export(Stamp, lab.Version):
    name: str = Field(min_length=1, max_length=64)
    preview: bool = False


def _safe(*values):
    if any("\0" in x or len(x) > 160 for x in values):
        raise HTTPException(422, "Check the request")


def _lock(c, *chats):
    # Same transaction lock and order as spaces, portability and restore.
    q(c, "SELECT pg_advisory_xact_lock(394222)")
    for cid in sorted(set(chats)):
        _safe(cid)
        if not q(c, "SELECT id FROM chats WHERE id=:cid FOR UPDATE", cid=cid).first():
            raise HTTPException(404, "Chat not found")


def _row(c, cid, fid, rev=None, table="space_files"):
    _safe(cid, fid)
    row = q(
        c,
        f"SELECT *,xmin::text AS rev FROM {table} WHERE chat_id=:cid AND id=:fid"
        + (" FOR UPDATE" if rev is not None else ""),
        cid=cid,
        fid=fid,
    ).first()
    if not row:
        raise HTTPException(404, "Record not found in this chat")
    if rev is not None and row.rev != rev:
        raise HTTPException(409, STALE)
    return row


def _folder_name(c, cid, fid, parent, value, creating=False):
    """Check the proposed tree while holding _lock, including all moved descendants."""
    name = spaces.clean(value)
    if "/" in name or "\\" in name or name in (".", ".."):
        raise HTTPException(422, "Specify a folder name without a path")
    rows = q(
        c, "SELECT id,name,parent FROM drive_folders WHERE chat_id=:cid", cid=cid
    ).all()
    if creating and len(rows) >= 32:
        raise HTTPException(409, "At most 32 folders per chat")
    parents = {r.id: r.parent for r in rows}
    if parent is not None and parent not in parents:
        raise HTTPException(404, "Parent folder not found in this chat")
    if any(
        r.id != fid and r.parent == parent and r.name.casefold() == name.casefold()
        for r in rows
    ):
        raise HTTPException(409, "A folder with this name already exists here")
    parents[fid] = parent
    # At most 32 chains of 8 nodes. No recursive query or user-supplied path.
    for node in parents:
        seen = set()
        while node is not None:
            if node in seen:
                raise HTTPException(
                    409, "Cannot move a folder into itself or its subfolder"
                )
            if len(seen) >= MAX_DEPTH:
                raise HTTPException(409, f"At most {MAX_DEPTH} folder levels")
            if node not in parents:
                raise HTTPException(409, STALE)
            seen.add(node)
            node = parents[node]
    return name


def _suffix(name):
    return name.rsplit(".", 1)[-1].lower()


def _destination(c, cid, folder, name, original=None, exclude=None):
    name = spaces.filename(name)
    if original and _suffix(name) != _suffix(original):
        raise HTTPException(422, "Keep the original file extension")
    if folder:
        _row(c, cid, folder, table="drive_folders")
    rows = q(
        c,
        """SELECT id,name FROM space_files WHERE chat_id=:cid
        AND drive_folder IS NOT DISTINCT FROM CAST(:folder AS text)""",
        cid=cid,
        folder=folder,
    )
    if any(r.id != exclude and r.name.casefold() == name.casefold() for r in rows):
        raise HTTPException(
            409, "A file with this name already exists in the folder. Choose another name."
        )
    return name


def _quota(c, cid, size, exclude=None):
    count, total, used = q(
        c,
        """SELECT count(*) FILTER (WHERE chat_id=:cid), count(*),
        coalesce(sum(octet_length(body)),0) FROM space_files
        WHERE id IS DISTINCT FROM CAST(:exclude AS text)""",
        cid=cid,
        exclude=exclude,
    ).one()
    if count >= 20 or total >= 500 or used + size > 100 * 1024**2:
        raise HTTPException(409, "Limit: 20 files per chat, 500 files and 100 MiB in total")


def _add(c, cid, folder, name, data, preview):
    _quota(c, cid, len(data))
    return dict(
        q(
            c,
            """INSERT INTO space_files(id,chat_id,drive_folder,name,body,preview)
        VALUES(:id,:cid,:folder,:name,:data,:preview) RETURNING id,name,xmin::text AS rev""",
            id=uuid4().hex,
            cid=cid,
            folder=folder,
            name=name,
            data=data,
            preview=preview,
        )
        .mappings()
        .one()
    )


def trash(c, cid, fid, rev=None):
    """Also usable from the legacy spaces DELETE inside its db.begin()."""
    _lock(c, cid)
    row = _row(c, cid, fid, rev)
    count, used = q(
        c, "SELECT count(*),coalesce(sum(octet_length(body)),0) FROM drive_trash"
    ).one()
    if count >= TRASH_COUNT or used + len(row.body) > TRASH_BYTES:
        raise HTTPException(
            409,
            "Trash is full (50 files or 25 MiB). Permanently delete unneeded files from it.",
        )
    if not q(
        c,
        """WITH removed AS (DELETE FROM space_files WHERE chat_id=:cid AND id=:fid
        RETURNING id,chat_id,name,body,preview,drive_folder,drive_history,created_at)
        INSERT INTO drive_trash(id,chat_id,name,body,preview,drive_folder,drive_history,created_at)
        SELECT * FROM removed ON CONFLICT DO NOTHING RETURNING id""",
        cid=cid,
        fid=fid,
    ).first():
        raise HTTPException(409, STALE)
    return {"id": fid}


def _checked(values):
    try:
        return lab.checked_files(values)
    except ValueError:
        raise HTTPException(
            422,
            "Lab: up to 16 files, 64 KiB per file, 256 KiB in total. Check the names.",
        ) from None


def _text(name, data):
    if _suffix(name) not in TEXT or len(data) > EDIT_LIMIT:
        raise HTTPException(422, "Editor: TXT, MD, CSV, or JSON up to 100,000 bytes")
    return spaces.extract(name, data)


def _summary(c, cid, term, deleted):
    table, date, extra = (
        ("drive_trash", "deleted_at", "false")
        if deleted
        else ("space_files", "created_at", "excerpt<>''")
    )
    return [
        dict(r)
        for r in q(
            c,
            f"""SELECT id,name,drive_folder AS folder,
        xmin::text AS rev, octet_length(body) AS size, {date} AS date, {extra} AS linked,
        (:term='' OR strpos(lower(name),lower(:term))>0 OR
        strpos(lower(preview),lower(:term))>0) AS matches
        FROM {table} WHERE chat_id=:cid ORDER BY {date} DESC,id""",
            cid=cid,
            term=term,
        ).mappings()
    ]


def install(app, db, owner):
    api = APIRouter(prefix="/api/drive/{cid}", dependencies=[Depends(owner)])

    @api.get("")
    def index(cid: str, term: str = Query("", max_length=160)):
        _safe(cid, term)
        with db.begin() as c:
            q(c, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            workspace = lab._space(c, cid)
            files = _checked(workspace["files"])
            watch = {}
            if q(c, "SELECT to_regclass('inbox_rules') IS NOT NULL").scalar():
                watch = dict(
                    q(
                        c,
                        "SELECT folder, mode FROM inbox_rules WHERE chat_id=:cid AND folder IS NOT NULL AND NOT stopped AND remaining>0",
                        cid=cid,
                    ).all()
                )
            return dict(
                files=_summary(c, cid, term, False),
                trash=_summary(c, cid, term, True),
                max_depth=MAX_DEPTH,
                folders=[
                    dict(r, watch=watch.get(r.id))
                    for r in q(
                        c,
                        "SELECT id,name,parent,xmin::text AS rev FROM drive_folders WHERE chat_id=:cid ORDER BY lower(name),id",
                        cid=cid,
                    ).mappings()
                ],
                lab=dict(
                    version=workspace["version"],
                    files=[
                        dict(name=k, size=len(base64.b64decode(v)))
                        for k, v in files.items()
                    ],
                ),
            )

    @api.post("/folders")
    def folder(cid: str, item: NewFolder):
        with db.begin() as c:
            _lock(c, cid)
            fid = uuid4().hex
            q(
                c,
                "INSERT INTO drive_folders(id,chat_id,name,parent) VALUES(:id,:cid,:name,:parent)",
                id=fid,
                cid=cid,
                parent=item.parent,
                name=_folder_name(c, cid, fid, item.parent, item.name, creating=True),
            )
            return {"id": fid}

    @api.patch("/folders/{fid}")
    def rename_folder(cid: str, fid: str, item: RenameFolder):
        with db.begin() as c:
            _lock(c, cid)
            row = _row(c, cid, fid, item.rev, "drive_folders")
            fields = item.model_fields_set
            if ("name" not in fields and "parent" not in fields) or (
                "name" in fields and item.name is None
            ):
                raise HTTPException(422, "Specify the folder name or location")
            # Legacy PATCH {name, rev} must never move a nested folder to root.
            parent = item.parent if "parent" in fields else row.parent
            q(
                c,
                "UPDATE drive_folders SET name=:name,parent=:parent WHERE id=:id",
                id=fid,
                parent=parent,
                name=_folder_name(c, cid, fid, parent, item.name or row.name),
            )
            return {"id": fid}

    @api.delete("/folders/{fid}")
    def remove_folder(cid: str, fid: str, rev: str):
        with db.begin() as c:
            _lock(c, cid)
            _row(c, cid, fid, rev, "drive_folders")
            if q(
                c,
                """SELECT 1 FROM space_files WHERE drive_folder=:id
                UNION ALL SELECT 1 FROM drive_folders WHERE parent=:id""",
                id=fid,
            ).first():
                raise HTTPException(
                    409, "First move or delete the files and subfolders"
                )
            q(c, "DELETE FROM drive_folders WHERE id=:id", id=fid)
            return {"id": fid}

    @api.post("/files")
    def create(cid: str, item: NewText):
        name = spaces.filename(item.name)
        data = item.text.encode()
        preview = _text(name, data)
        with db.begin() as c:
            _lock(c, cid)
            _destination(c, cid, item.folder, name)
            return _add(c, cid, item.folder, name, data, preview)

    @api.get("/files/{fid}")
    def read(cid: str, fid: str, version: str = ""):
        with db.connect() as c:
            row = _row(c, cid, fid)
            history = json.loads(row.drive_history)
            editable = _suffix(row.name) in TEXT and len(row.body) <= EDIT_LIMIT
            value = bytes(row.body).decode("utf-8-sig") if editable else row.preview
            if version:
                value = _snapshot(history, version).decode("utf-8-sig")
            return dict(
                name=row.name,
                rev=row.rev,
                text=value,
                editable=editable,
                preview_size=len(row.preview.encode()),
                history=[
                    dict(id=h["id"], date=h["date"], size=h["size"]) for h in history
                ],
            )

    def _snapshot(history, version):
        for h in history:
            if h["id"] == version:
                return base64.b64decode(h["data"], validate=True)
        raise HTTPException(404, "Version not found")

    def change(cid, fid, rev, data=None, version=None):
        # Parse (including isolated JSON validation) outside all write locks.
        with db.connect() as c:
            old = _row(c, cid, fid)
            if rev != old.rev:
                raise HTTPException(409, STALE)
            if len(old.body) > EDIT_LIMIT:
                raise HTTPException(422, "File too large for the editor")
            history = json.loads(old.drive_history)
            if version is not None:
                data = _snapshot(history, version)
        preview = _text(old.name, data)
        with db.begin() as c:
            _lock(c, cid)
            row = _row(c, cid, fid, rev)
            if bytes(row.body) == data:
                return {"id": fid, "rev": rev}
            _quota(c, cid, len(data), fid)
            history.insert(
                0,
                dict(
                    id=uuid4().hex,
                    date=datetime.now(timezone.utc).isoformat(),
                    size=len(old.body),
                    data=base64.b64encode(old.body).decode(),
                ),
            )
            return dict(
                q(
                    c,
                    """UPDATE space_files SET body=:data, preview=:preview, excerpt='',
                drive_history=:history WHERE id=:fid RETURNING id,xmin::text AS rev""",
                    data=data,
                    preview=preview,
                    history=json.dumps(history[:VERSIONS]),
                    fid=fid,
                )
                .mappings()
                .one()
            )

    @api.put("/files/{fid}")
    def edit(cid: str, fid: str, item: Change):
        return change(cid, fid, item.rev, data=item.text.encode())

    @api.post("/files/{fid}/versions/{version}")
    def restore_version(cid: str, fid: str, version: str, item: Stamp):
        return change(cid, fid, item.rev, version=version)

    def transfer(cid, fid, item, copy):
        with db.begin() as c:
            _lock(c, cid, item.chat)
            row = _row(c, cid, fid, item.rev)
            name = _destination(
                c, item.chat, item.folder, item.name, row.name, None if copy else fid
            )
            if copy:
                return _add(c, item.chat, item.folder, name, row.body, row.preview)
            _quota(c, item.chat, len(row.body), fid)
            return dict(
                q(
                    c,
                    """UPDATE space_files SET name=:name,drive_folder=:folder,
                chat_id=:chat,excerpt=CASE WHEN chat_id=:chat THEN excerpt ELSE '' END
                WHERE id=:fid RETURNING id,name,xmin::text AS rev""",
                    name=name,
                    folder=item.folder,
                    chat=item.chat,
                    fid=fid,
                )
                .mappings()
                .one()
            )

    @api.patch("/files/{fid}")
    def move(cid: str, fid: str, item: Destination):
        return transfer(cid, fid, item, False)

    @api.post("/files/{fid}/copy")
    def copy(cid: str, fid: str, item: Destination):
        return transfer(cid, fid, item, True)

    @api.delete("/files/{fid}")
    def remove(cid: str, fid: str, rev: str):
        with db.begin() as c:
            return trash(c, cid, fid, rev)

    @api.post("/trash/{fid}")
    def recover(cid: str, fid: str, item: Recover):
        with db.begin() as c:
            _lock(c, cid)
            row = _row(c, cid, fid, item.rev, "drive_trash")
            name = _destination(c, cid, row.drive_folder, item.name, row.name)
            _quota(c, cid, len(row.body))
            if not q(
                c,
                """INSERT INTO space_files(id,chat_id,name,body,preview,drive_folder,drive_history,created_at)
                SELECT id,chat_id,:name,body,preview,drive_folder,drive_history,created_at FROM drive_trash
                WHERE id=:fid ON CONFLICT DO NOTHING RETURNING id""",
                fid=fid,
                name=name,
            ).first():
                raise HTTPException(409, STALE)
            q(c, "DELETE FROM drive_trash WHERE id=:fid", fid=fid)
            return {"id": fid}

    @api.delete("/trash/{fid}")
    def purge(cid: str, fid: str, rev: str):
        with db.begin() as c:
            _lock(c, cid)
            _row(c, cid, fid, rev, "drive_trash")
            q(c, "DELETE FROM drive_trash WHERE id=:fid", fid=fid)
            return {"id": fid}

    @api.post("/lab")
    def from_lab(cid: str, item: Import):
        _safe(cid)
        name = spaces.filename(item.name)
        with db.connect() as c:
            state = lab._space(c, cid)
            if state["version"] != item.version:
                raise HTTPException(409, STALE)
            encoded = _checked(state["files"]).get(item.source)
            if encoded is None:
                raise HTTPException(404, "Lab file not found")
        data = base64.b64decode(encoded, validate=True)
        preview = spaces.extract(name, data)
        with db.begin() as c:
            _lock(c, cid)
            if _checked(lab._current(c, cid, item.version)).get(item.source) != encoded:
                raise HTTPException(409, STALE)
            _destination(c, cid, item.folder, name)
            return _add(c, cid, item.folder, name, data, preview)

    @api.post("/files/{fid}/lab")
    def to_lab(cid: str, fid: str, item: Export):
        with db.begin() as c:
            _lock(c, cid)
            files = _checked(lab._current(c, cid, item.version))
            row = _row(c, cid, fid, item.rev)
            if any(n.casefold() == item.name.casefold() for n in files):
                raise HTTPException(
                    409, "The lab already has such a file. Change the copy name."
                )
            if item.preview:
                if not row.preview.strip() or not item.name.lower().endswith(".txt"):
                    raise HTTPException(
                        422, "A text copy needs non-empty text and a name ending in .txt"
                    )
                data = (
                    row.preview.encode()[: lab.LIMIT].decode("utf-8", "ignore").encode()
                )
            else:
                if len(row.body) > lab.LIMIT or _suffix(row.name) != _suffix(item.name):
                    raise HTTPException(
                        422, "The original must be up to 64 KiB, with its original extension"
                    )
                data = row.body
            files[item.name] = base64.b64encode(data).decode()
            _checked(files)
            lab._store(c, cid, item.version, files)
            return dict(
                version=item.version + 1,
                size=len(data),
                truncated=item.preview and len(row.preview.encode()) > len(data),
            )

    app.state.drive_trash = trash  # Optional hook for standalone Spaces installations.
    app.include_router(api)

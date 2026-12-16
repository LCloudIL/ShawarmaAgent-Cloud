"""Single-owner, data-only PWA transfer. Not an operational database backup."""

import hashlib
import hmac
import io
import json
import re
import secrets
import time
from collections import Counter
from datetime import datetime, timezone
from threading import BoundedSemaphore
from uuid import uuid4

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image
from sqlalchemy import text
from starlette.concurrency import run_in_threadpool

import library
import spaces

MAGIC = b"SHAWARMA-PWA\x01"
MAX_ARCHIVE = 15_000_000
MAX_META = 4096
MAX_LINE = 400_000
LIMITS = {"space": 100, "chat": 1000, "job": 10000, "file": 500, "entry": 2000}
SLOT = BoundedSemaphore(1)
TOO_BIG = "Слишком много данных для переноса. Выберите один чат или используйте полную резервную копию."
REVIEW = "Сначала проверьте этот архив ещё раз."


def init(c):
    c.execute(
        text(
            """CREATE TABLE IF NOT EXISTS portable_imports(
        digest bytea PRIMARY KEY, imported_at timestamptz NOT NULL DEFAULT now())"""
        )
    )


def _cipher(password, salt):
    key = Scrypt(salt=salt, length=32, n=2**17, r=8, p=1).derive(password.encode())
    return AESGCM(key)


def _seal(password, plain):
    salt, nonce = secrets.token_bytes(16), secrets.token_bytes(12)
    header = MAGIC + salt + nonce
    return header + _cipher(password, salt).encrypt(nonce, plain, header)


def _open(password, archive):
    n = len(MAGIC)
    if not archive.startswith(MAGIC) or len(archive) <= n + 44:
        raise HTTPException(422, "Нужен архив PWA версии 1, не .minisbak.")
    header = archive[: n + 28]
    try:
        return _cipher(password, header[n : n + 16]).decrypt(
            header[-12:], archive[len(header) :], header
        )
    except InvalidTag:
        raise HTTPException(422, "Неверный пароль или повреждённый архив.") from None


def _check(ok):
    if not ok:
        raise ValueError


def _unique(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs))
    return obj


def _json(line):
    obj = json.loads(line.decode(), object_pairs_hook=_unique)
    _check(type(obj) is dict)
    for v in obj.values():
        _check(v is None or type(v) in (str, int, bool))
        if isinstance(v, str):
            _check("\0" not in v)
            v.encode()  # Reject unpaired JSON surrogate escapes before SQL binding.
    return obj


def _code(prompt):
    return bool(re.match(r"^\s*/(?:python|js|sh)(?:\s|$)", prompt))


def _snapshot(db, scope, cid):
    """A consistent export. Only the projected fields below can leave the DB."""
    out = io.BytesIO()
    with db.begin() as c:
        c.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))

        def emit(kind, sql):
            statement = text(sql).execution_options(yield_per=1)
            with c.execute(statement, {"cid": cid, "all_rows": scope == "all"}) as rows:
                count = 0
                for row in rows.mappings():
                    item = dict(row)
                    blob = item.pop("blob", None) or b""
                    if kind == "job":
                        if _code(item["prompt"]):
                            continue
                        if item["status"] in ("running", "queued"):
                            item.update(status="cancelled", result=None)
                    if kind == "chat" and _code(item["title"]):
                        # main.chat() can derive a title from the first 64 prompt characters.
                        item["title"] = "Чат без названия"
                    if "created_at" in item:
                        item["created_at"] = (
                            item["created_at"].astimezone(timezone.utc).isoformat()
                        )
                        item["size"] = len(blob)
                    line = (
                        json.dumps(
                            dict(type=kind, **item),
                            ensure_ascii=False,
                            separators=(",", ":"),
                        ).encode()
                        + b"\n"
                    )
                    count += 1
                    if (
                        count > LIMITS[kind]
                        or len(line) > MAX_LINE
                        or out.tell() + len(line) + len(blob) + len(MAGIC) + 44
                        > MAX_ARCHIVE
                    ):
                        raise HTTPException(413, TOO_BIG)
                    out.write(line)
                    out.write(blob)

        if scope != "global":
            emit(
                "space",
                """SELECT id,name FROM spaces WHERE :all_rows OR id IN
                 (SELECT space_id FROM chats WHERE id=:cid) ORDER BY id""",
            )
            emit(
                "chat",
                "SELECT id,title,space_id FROM chats WHERE :all_rows OR id=:cid ORDER BY id",
            )
            if scope == "chat" and not out.tell():
                raise HTTPException(404, "Чат не найден.")
            emit(
                "job",
                """SELECT chat_id,prompt,result,status,created_at,image AS blob
                 FROM jobs WHERE :all_rows OR chat_id=:cid ORDER BY seq""",
            )
            emit(
                "file",
                """SELECT chat_id,name,body AS blob,created_at FROM space_files
                 WHERE :all_rows OR chat_id=:cid ORDER BY id""",
            )
        emit(
            "entry",
            """SELECT chat_id,kind,title,body,relevant FROM library_entries
             WHERE :all_rows OR chat_id IS NOT DISTINCT FROM :cid ORDER BY id""",
        )
    if not out.tell():
        raise HTTPException(422, "Нет данных для переноса.")
    return out.getvalue()


def _id(value):
    _check(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value))


def _photo(data):
    _check(data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"))
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG"]) as im:
            _check(max(im.size) <= 1600)
            im.load()
            return im.width * im.height
    except (Image.DecompressionBombError, OSError, SyntaxError, OverflowError):
        raise ValueError from None


def _parse(plain):
    """Bound each flat JSON metadata line *before* decoding, then consume exact bytes."""
    stream = io.BytesIO(plain)
    groups = {k: [] for k in LIMITS}
    seen = {"space": set(), "chat": set()}
    files, entries = Counter(), Counter()
    pixels = photos = pdfs = preview_chars = 0
    while stream.tell() < len(plain):
        line = stream.readline(MAX_LINE + 1)
        _check(len(line) <= MAX_LINE and line.endswith(b"\n"))
        item = _json(line)
        kind = item.get("type")
        _check(kind in LIMITS and len(groups[kind]) < LIMITS[kind])
        del item["type"]
        if kind in seen:
            _id(item["id"])
            _check(item["id"] not in seen[kind])
            seen[kind].add(item["id"])
            if kind == "space":
                _check(item.keys() == {"id", "name"})
                _check(
                    isinstance(item["name"], str)
                    and len(item["name"]) <= 100
                    and spaces.clean(item["name"]) == item["name"]
                )
            else:
                _check(item.keys() == {"id", "title", "space_id"})
                _check(item["space_id"] is None or item["space_id"] in seen["space"])
                title = item["title"]
                _check(
                    isinstance(title, str)
                    and 1 <= len(title) <= 100
                    and not _code(title)
                )
        else:
            cid = item["chat_id"]
            _check(cid in seen["chat"] or (kind == "entry" and cid is None))
            if kind == "entry":
                _check(item.keys() == {"chat_id", "kind", "title", "body", "relevant"})
                entries[cid] += 1
                _check(entries[cid] <= 200)
                entry = library.Entry(
                    scope="global" if cid is None else "chat",
                    enabled=False,
                    **{k: v for k, v in item.items() if k != "chat_id"},
                )
                item = (cid, entry)
            else:
                size = item.pop("size")
                _check(type(size) is int and 0 <= size <= spaces.MAX_BYTES)
                data = stream.read(size)
                _check(len(data) == size)
                stamp = item["created_at"]
                _check(
                    isinstance(stamp, str)
                    and len(stamp) <= 32
                    and stamp.endswith("+00:00")
                )
                item["created_at"] = datetime.fromisoformat(stamp)
                _check(item["created_at"].tzinfo == timezone.utc)
                if kind == "job":
                    _check(
                        item.keys()
                        == {"chat_id", "created_at", "prompt", "result", "status"}
                    )
                    prompt, result = item["prompt"], item["result"]
                    # A migrated history may start with a standalone assistant reply.
                    assistant_only = (
                        prompt == ""
                        and item["status"] == "done"
                        and isinstance(result, str)
                        and result.strip()
                    )
                    _check(
                        isinstance(prompt, str)
                        and (prompt.strip() or assistant_only)
                        and len(prompt) <= 16000
                        and not _code(prompt)
                    )
                    _check(item["status"] in ("done", "failed", "cancelled"))
                    _check(
                        (result is None and item["status"] != "done")
                        or (isinstance(result, str) and len(result) <= 50000)
                    )
                    if data:
                        pixels += _photo(data)
                        photos += 1
                        _check(pixels <= 100_000_000 and photos <= 500)
                    item["image"] = data or None
                else:
                    _check(item.keys() == {"chat_id", "created_at", "name"})
                    files[cid] += 1
                    name = item["name"]
                    _check(
                        files[cid] <= 20
                        and isinstance(name, str)
                        and spaces.filename(name) == name
                    )
                    pdfs += int(name.lower().endswith(".pdf"))
                    _check(pdfs <= 10)
                    item["body"] = data
                    item["preview"] = spaces.extract(name, data)
                    preview_chars += len(item["preview"])
                    _check(preview_chars <= 4_000_000)
        groups[kind].append(item)
    _check(any(groups.values()))
    counts = {k: len(v) for k, v in groups.items()}
    counts.update(
        photo=photos,
        global_entries=entries[None],
        skill=sum(e.kind == "skill" for _, e in groups["entry"]),
    )
    return groups, counts


def _validate(plain):
    try:
        return _parse(plain)
    except (ValueError, TypeError, RecursionError, KeyError, OverflowError):
        raise HTTPException(
            422, "Недопустимые записи или превышены лимиты формата PWA."
        ) from None


def _capacity(c, groups, counts):
    if c.scalar(text("SELECT count(*) FROM spaces")) + counts["space"] > 100:
        raise HTTPException(409, "Не хватает места: максимум 100 пространств.")
    total, amount = c.execute(
        text("SELECT count(*),coalesce(sum(octet_length(body)),0) FROM space_files")
    ).one()
    if (
        total + counts["file"] > 500
        or amount + sum(len(f["body"]) for f in groups["file"]) > 100 * 1024**2
    ):
        raise HTTPException(409, "Не хватает места: максимум 500 файлов и 100 МБ.")
    library._room(c, None, counts["global_entries"])


def _restore(db, digest, groups, counts):
    with db.begin() as c:
        # The unique claim rolls back with the data. Concurrent retries wait for it.
        if not c.scalar(
            text(
                """INSERT INTO portable_imports(digest) VALUES (:d)
             ON CONFLICT DO NOTHING RETURNING true"""
            ),
            {"d": digest},
        ):
            return False
        # Use the same quota locks as the ordinary write paths.
        c.execute(text("SELECT pg_advisory_xact_lock(394221)"))
        c.execute(text("SELECT pg_advisory_xact_lock(394222)"))
        c.execute(text(library._LOCK))
        _capacity(c, groups, counts)
        folders = {r["id"]: uuid4().hex for r in groups["space"]}
        chats = {r["id"]: uuid4().hex for r in groups["chat"]}
        for r in groups["space"]:
            c.execute(
                text("INSERT INTO spaces(id,name) VALUES(:id,:name)"),
                dict(id=folders[r["id"]], name=r["name"]),
            )
        for r in groups["chat"]:
            c.execute(
                text("INSERT INTO chats(id,title,space_id) VALUES(:id,:title,:space)"),
                dict(
                    id=chats[r["id"]],
                    title=r["title"],
                    space=folders.get(r["space_id"]),
                ),
            )
        for r in groups["job"]:
            c.execute(
                text(
                    """INSERT INTO jobs(id,chat_id,prompt,status,result,created_at,image)
                     VALUES(:id,:chat_id,:prompt,:status,:result,:created_at,:image)"""
                ),
                dict(r, id=uuid4().hex, chat_id=chats[r["chat_id"]]),
            )
        for r in groups["file"]:
            c.execute(
                text(
                    """INSERT INTO space_files(id,chat_id,name,body,preview,excerpt,created_at)
                     VALUES(:id,:chat_id,:name,:body,:preview,'',:created_at)"""
                ),
                dict(r, id=uuid4().hex, chat_id=chats[r["chat_id"]]),
            )
        for cid, entry in groups["entry"]:
            library._insert(c, entry, chats.get(cid))
    return True


def install(app, db, owner):
    api = APIRouter(prefix="/api/portability")
    review_key = secrets.token_bytes(32)

    def ticket(session, archive, expiry):
        data = (
            str(expiry).encode()
            + b":"
            + hashlib.sha256(archive).digest()
            + str(session).encode()
        )
        return hmac.new(review_key, data, hashlib.sha256).hexdigest()

    def process(action, session, meta, archive):
        password = meta.get("password")
        if not isinstance(password, str) or not (
            12 <= len(password) <= 256 and password.strip()
        ):
            raise HTTPException(422, "Пароль архива: от 12 до 256 символов.")
        if action == "export":
            scope, cid = meta.get("scope"), meta.get("chat_id")
            if (
                archive
                or meta.keys() != {"password", "scope", "chat_id"}
                or scope not in ("all", "global", "chat")
                or not (
                    isinstance(cid, str) and 1 <= len(cid) <= 64
                    if scope == "chat"
                    else cid is None
                )
            ):
                raise HTTPException(422, "Проверьте область переноса.")
            plain = _snapshot(db, scope, cid)
            _validate(plain)  # Never offer a download that fails the import bounds.
            return Response(
                _seal(password, plain),
                media_type="application/octet-stream",
                headers={
                    **spaces.attachment("shawarma.pwabackup"),
                    "Cache-Control": "no-store",
                },
            )
        if action == "import":
            expiry, token = meta.get("expires"), meta.get("token")
            if (
                meta.keys() != {"password", "confirm", "expires", "token"}
                or meta.get("confirm") is not True
                or type(expiry) is not int
                or not time.time() < expiry <= time.time() + 900
                or not isinstance(token, str)
                or not hmac.compare_digest(
                    token.encode(), ticket(session, archive, expiry).encode()
                )
            ):
                raise HTTPException(409, REVIEW)
        elif meta.keys() != {"password"}:
            raise HTTPException(422, "Проверьте запрос.")
        plain = _open(password, archive)
        groups, counts = _validate(plain)
        digest = hashlib.sha256(plain).digest()
        if action == "import":
            added = _restore(db, digest, groups, counts)
            return {"counts": counts, "duplicate": not added}
        with db.connect() as c:
            duplicate = bool(
                c.scalar(
                    text("SELECT true FROM portable_imports WHERE digest=:d"),
                    {"d": digest},
                )
            )
            if not duplicate:
                _capacity(c, groups, counts)
        expiry = int(time.time()) + 900
        return {
            "counts": counts,
            "duplicate": duplicate,
            "titles": [r["title"] for r in groups["chat"][:5]],
            "names": [r["name"] for r in groups["space"][:5]],
            "expires": expiry,
            "token": ticket(session, archive, expiry),
        }

    @api.post("/{action}")
    async def transfer(action: str, request: Request, session=Depends(owner)):
        if action not in ("export", "preview", "import"):
            raise HTTPException(404)
        if request.headers.get("content-type") != "application/octet-stream":
            raise HTTPException(415, "Нужен двоичный запрос PWA.")
        if not SLOT.acquire(blocking=False):
            raise HTTPException(429, "Дождитесь окончания другого переноса.")
        try:
            # No password in a URL, filename, HTTP header, validation error or DB query.
            limit = MAX_META + (0 if action == "export" else MAX_ARCHIVE)
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    raise HTTPException(413, "Размер архива — до 15 МБ.")
                body.extend(chunk)
            split = body.find(b"\n", 0, MAX_META)
            try:
                _check(split > 0)
                meta = _json(body[:split])
            except (ValueError, RecursionError):
                raise HTTPException(422, "Проверьте запрос.") from None
            if len(body) - split - 1 > MAX_ARCHIVE:
                raise HTTPException(413, "Размер архива — до 15 МБ.")
            archive = bytes(memoryview(body)[split + 1 :])
            del body
            return await run_in_threadpool(process, action, session, meta, archive)
        finally:
            SLOT.release()

    app.include_router(api)

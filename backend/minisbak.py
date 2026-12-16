"""Local, insert-only minisbak/1 reader. No HTTP, extraction or worker imports."""

import argparse
import base64
import getpass
import hashlib
import hmac
import io
import json
import os
import re
import stat
import struct
import sys
import warnings
import zipfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

import spaces

MIB = 1024**2
MAX_ZIP = 256 * MIB
MAX_MEMBER = 65 * MIB
MAX_LINES = 100000
CATEGORIES = ("chats", "skills", "memory", "shared_files")
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


class Invalid(Exception):
    """Only fixed, non-sensitive diagnostic messages may reach the terminal."""


def require(ok, reason="Invalid backup structure."):
    if not ok:
        raise Invalid(reason)


def string(s):
    require(isinstance(s, str) and "\x00" not in s)
    s.encode("utf-8")  # reject isolated surrogates before the transaction
    return s


def identifier(s):
    require(0 < len(string(s)) <= 256 and s.isprintable())
    return s


def uid(*parts):
    raw = json.dumps(["minisbak/1", *parts], ensure_ascii=False).encode()
    return hashlib.sha256(raw).hexdigest()[:32]


def unique(pairs):
    out = {}
    for key, val in pairs:
        require(key not in out, "Duplicate JSON key.")
        out[key] = val
    return out


def obj(raw):
    row = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    require(isinstance(row, dict))
    return row


def path_parts(name):
    parts = string(name).split("/")
    require(
        len(name.encode()) <= 4096
        and len(parts) <= 64
        and name.isprintable()
        and not re.search(r"[\\:]", name)
        and all(x not in ("", ".", "..") for x in parts),
        "Invalid path in the archive.",
    )
    return parts


def private(parts):
    # Never select credentials/config members; also exclude common private document names.
    return any(
        s.startswith(".")
        or re.search(
            r"secret|credential|password|passphrase|api[-_ ]?key|private[-_ ]?key|token|cookie|env_vars|\u043f\u0430\u0440\u043e\u043b|\u0441\u0435\u043a\u0440\u0435\u0442",
            s,
            re.I,
        )
        for s in parts
    )


def preflight(src):
    # Bound the central directory BEFORE ZipFile allocates ZipInfo objects.
    src.seek(0, 2)
    size = src.tell()
    require(22 <= size <= MAX_ZIP, "ZIP size out of limits.")
    src.seek(-22, 2)
    sig, disk, start, count, total, length, offset, comment = struct.unpack(
        "<4s4H2IH", src.read(22)
    )
    require(
        sig == b"PK\x05\x06"
        and disk == start == comment == 0
        and 0 < count == total <= 10000
        and length <= 4 * MIB
        and offset + length == size - 22,
        "Unsupported ZIP structure.",
    )
    src.seek(offset)
    directory = src.read(length)
    pos = 0
    for _ in range(count):
        require(directory[pos : pos + 4] == b"PK\x01\x02")
        pos += 46 + sum(struct.unpack_from("<HHH", directory, pos + 28))
    require(pos == length and directory[-20:-16] != b"PK\x06\x07")


def prompt_password():
    require(sys.stdin.isatty(), "A local terminal (TTY) is required to enter the password.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        return getpass.getpass("Backup password: ")


def unlock(enc, raw, mac):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    kdf = enc["kdf"]
    salt = base64.b64decode(kdf["salt"], validate=True)
    require(
        enc["scheme"] == "minisbak-enc/1"
        and kdf["alg"] == "pbkdf2-hmac-sha256"
        and len(salt) == 16
        and kdf.get("iterations", 600000) == 600000,
        "Unsupported encryption scheme or KDF parameters.",
    )
    password = prompt_password()
    require(password, "Password not entered.")
    master = PBKDF2HMAC(
        algorithm=hashes.SHA256(), length=32, salt=salt, iterations=600000
    ).derive(password.encode())

    def sub(label):
        return HKDF(
            algorithm=hashes.SHA256(), length=32, salt=None, info=b"minisbak/" + label
        ).derive(master)

    verifier = hmac.digest(sub(b"verify"), b"minisbak-v1", "sha256")[:16]
    require(
        hmac.compare_digest(verifier, base64.b64decode(enc["verifier"], validate=True))
        and hmac.compare_digest(
            hmac.digest(sub(b"mac"), raw, "sha256"),
            base64.b64decode(mac.strip(), validate=True),
        ),
        "Wrong password or damaged manifest.",
    )
    return AESGCM(sub(b"data"))


def decrypt(cipher, name, data):
    require(data[:4] == b"MBK1")
    pos, segment = 4, 0
    plain = bytearray()
    while pos < len(data):
        n = struct.unpack_from(">I", data, pos)[0]
        pos += 4
        require(28 < n <= 4 * MIB + 28 and pos + n <= len(data) and segment < 1024)
        plain.extend(
            cipher.decrypt(
                data[pos : pos + 12],
                data[pos + 12 : pos + n],
                f"{name}#{segment}".encode(),
            )
        )
        pos += n
        segment += 1
    return bytes(plain)


class Package:
    def __init__(self, z):
        self.z = z
        self.members = {}
        self.lines = 0
        total = 0
        seen = set()
        for entry in z.infolist():
            name = entry.orig_filename
            # BackupZipWriter uses UTF-8 even when bit 11 is clear.
            if not entry.flag_bits & 0x800:
                name = name.encode("cp437").decode("utf-8")
            key = name.removesuffix("/")
            path_parts(key)
            typ = stat.S_IFMT(entry.external_attr >> 16)
            require(
                key not in seen
                and typ in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG)
                and not entry.flag_bits & 1
                and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                "Unsafe or duplicate ZIP entry.",
            )
            seen.add(key)
            total += entry.file_size
            require(
                entry.file_size <= MAX_MEMBER and total <= MAX_ZIP,
                "Unpacked data limit exceeded.",
            )
            if not entry.is_dir():
                self.members[name] = entry
        raw = self.read("manifest.json", 4 * MIB)
        manifest = obj(raw)
        require(
            manifest["format"] == "minisbak/1"
            and not manifest.get("handoff")
            and not manifest.get("min_reader"),
            "A regular minisbak/1 backup without handoff and min_reader is required.",
        )
        enc = manifest.get("encryption")
        self.cipher = None
        self.suffix = ""
        if enc is not None:
            require("manifest.mac" in self.members, "A backup with manifest.mac is required.")
            self.cipher = unlock(enc, raw, self.read("manifest.mac", 256))
            self.suffix = ".enc"
        else:
            require(
                not manifest.get("manifest_mac")
                and "manifest.mac" not in self.members
                and not any(k.endswith(".enc") for k in self.members),
                "Encryption flags are inconsistent.",
            )
        self.integrity = manifest["integrity"]
        require(isinstance(self.integrity, dict))
        self.names = set()
        for name in self.members.keys() | self.integrity.keys():
            path_parts(name)
            if name.startswith(("data/", "blobs/", "files.index.")):
                require(
                    name.endswith(self.suffix), "Encryption flags are inconsistent."
                )
                self.names.add(name.removesuffix(self.suffix))

    def read(self, name, maximum):
        info = self.members[name]
        require(info.file_size <= maximum, "Archive component size exceeded.")
        with self.z.open(info) as f:
            raw = f.read(maximum + 1)
        require(len(raw) == info.file_size)
        return raw

    def data(self, path, maximum=MAX_MEMBER):
        name = path + self.suffix
        require(
            name in self.integrity and name in self.members,
            "Component or its SHA-256 is missing.",
        )
        raw = self.read(name, maximum)
        require(
            self.integrity[name] == hashlib.sha256(raw).hexdigest(),
            "Component SHA-256 mismatch.",
        )
        return decrypt(self.cipher, name, raw) if self.cipher else raw

    def rows(self, name):
        stream = io.BytesIO(self.data(name))
        while True:
            line = stream.readline(2 * MIB + 1)
            if not line:
                return
            self.lines += 1
            require(
                len(line) <= 2 * MIB and self.lines <= MAX_LINES,
                "JSONL limit exceeded.",
            )
            if line.strip():
                yield obj(line)

    def records(self, stem, kind):
        shards = []
        for path in self.names:
            m = re.fullmatch(r"data/" + stem + r"(?:-(\d{4,5}))?\.jsonl", path)
            if m:
                shards.append((int(m[1] or 1), path))
        for i, (number, name) in enumerate(sorted(shards), 1):
            require(number == i, "JSONL part numbering is broken.")
            for row in self.rows(name):
                require(
                    row["t"] == kind
                    and type(row["v"]) is int
                    and row["v"] == 1
                    and isinstance(row["d"], dict),
                    "Unknown JSONL record type or version.",
                )
                yield row["d"]


def date(row, key):
    if key == "createdAt" and row.get("createdAtMs") is not None:
        ms = row["createdAtMs"]
        require(type(ms) is int)
        return datetime.fromtimestamp(ms / 1000, timezone.utc)
    if not row.get(key):
        return EPOCH
    dt = datetime.fromisoformat(string(row[key]).replace("Z", "+00:00"))
    require(dt.tzinfo is not None)
    return dt


@dataclass
class Plan:
    folders: dict = field(default_factory=dict)
    chats: dict = field(default_factory=dict)
    jobs: list = field(default_factory=list)
    notes: dict = field(default_factory=dict)
    files: list = field(default_factory=list)
    stats: Counter = field(default_factory=Counter)

    def note(self, kind, source, title, body):
        title = string(title).strip() or "Minis"
        body = string(body)
        if not body.strip():
            self.stats["empty_notes"] += 1
            return
        for i in range(0, len(body), 16000):
            chunk = body[i : i + 16000]
            if not chunk.strip():
                continue
            key = uid(kind, source, i)
            require(key not in self.notes, "Duplicate library entry.")
            label = (
                title[:120] if len(body) <= 16000 else f"{title[:100]} · {1+i//16000}"
            )
            self.notes[key] = dict(id=key, kind=kind, title=label, body=chunk)
            require(
                len(self.notes) <= 200, "More than 200 library entries. Narrow the selection."
            )

    def counts(self):
        return dict(
            self.stats,
            folders=len(self.folders),
            chats=len(self.chats),
            turns=len(self.jobs),
            files=len(self.files),
            file_bytes=sum(len(r["body"]) for r in self.files),
            **{
                k: sum(r["kind"] == k for r in self.notes.values())
                for k in ("skill", "memory")
            },
        )


def chats(pkg, plan):
    for f in pkg.records("folders", "FolderV2"):
        key = uid("folder", identifier(f["id"]))
        require(key not in plan.folders)
        plan.folders[key] = dict(id=key, name=spaces.clean(string(f["name"]))[:100])
    for data in pkg.records("sessions", "SessionV2"):
        s = data.get("session", data)
        key = uid("chat", identifier(s["id"]))
        require(key not in plan.chats)
        folder = uid("folder", identifier(s["folderId"])) if s.get("folderId") else None
        if folder and folder not in plan.folders:
            plan.stats["missing_folders"] += 1
            folder = None
        title = string(s.get("title") or "").strip() or "Minis"
        plan.chats[key] = dict(
            id=key, title=title[:64], updated=date(s, "updatedAt"), space_id=folder
        )
    groups = defaultdict(list)
    seen = set()
    for msg in pkg.records("messages", "MessageV2"):
        cid = uid("chat", identifier(msg["sessionId"]))
        mid = identifier(msg["id"])
        require(
            cid in plan.chats and (cid, mid) not in seen,
            "Duplicate message or missing chat.",
        )
        seen.add((cid, mid))
        role = msg["role"]
        order = msg.get("sortOrder", 0)
        require(
            role in ("user", "assistant")
            and type(order) is int
            and isinstance(msg["parts"], list)
        )
        pieces = []
        for part in msg["parts"]:
            if part["type"] == "text":
                pieces.append(string(part["value"]))
            else:
                plan.stats["nontext_parts"] += 1
        body = "\n".join(pieces)
        if not body.strip() or body.lstrip().startswith(
            ("<system-reminder>", "(Interrupted mid-task", "(A scheduled task fired")
        ):
            plan.stats["omitted_messages"] += 1
            continue
        groups[cid].append((order, date(msg, "createdAt"), mid, role, body))
    for cid, messages in groups.items():
        turn = None
        for _, when, mid, role, body in sorted(messages):
            if role == "user" or turn is None:
                turn = dict(
                    id=uid("turn", cid, mid),
                    chat_id=cid,
                    created_at=when,
                    prompt=body if role == "user" else "",
                    result=[],
                )
                plan.jobs.append(turn)
            if role == "assistant":
                turn["result"].append(body)
    for turn in plan.jobs:
        turn["result"] = "\n\n".join(turn["result"])


def indexed_files(pkg, plan, selected, skills):
    if "files.index.jsonl" not in pkg.names:
        return
    seen, counts = set(), Counter()
    total = shared = 0
    for row in pkg.rows("files.index.jsonl"):
        path = row["path"]
        parts = path_parts(path)
        kind = row["category"]
        if kind not in selected or kind == "memory" or row.get("isDirectory"):
            continue
        if row.get("skipped") or private(parts):
            plan.stats["skipped_files"] += 1
            continue
        require(
            path not in seen
            and len(parts) >= 2
            and parts[0] == ("shared" if kind == "shared_files" else kind)
        )
        seen.add(path)
        size = row["size"]
        require(type(size) is int and size >= 0)
        if kind == "skills":
            if len(parts) != 3 or parts[-1] != "SKILL.md" or parts[1] in skills:
                plan.stats["ignored_skill_assets"] += 1
                continue
        else:
            try:
                name = spaces.filename(parts[-1])
            except HTTPException:
                plan.stats["skipped_files"] += 1
                continue
            if kind == "chats":
                cid = uid("chat", identifier(parts[1]))
                if len(parts) < 3 or cid not in plan.chats:
                    plan.stats["skipped_files"] += 1
                    continue
            else:
                cid = uid("shared", shared // 20)
            if counts[cid] >= 20:
                plan.stats["over_chat_limit"] += 1
                continue
        if not 0 < size <= spaces.MAX_BYTES:
            plan.stats["skipped_files"] += 1
            continue
        total += size
        require(
            total <= 100 * MIB and (kind == "skills" or len(plan.files) < 500),
            "File limit exceeded.",
        )
        sha = row["sha256"]
        require(re.fullmatch("[0-9a-f]{64}", sha))
        blob = pkg.data(f"blobs/{sha[:2]}/{sha}", spaces.MAX_BYTES + 4096)
        require(
            len(blob) == size and hashlib.sha256(blob).hexdigest() == sha,
            "File contents are damaged.",
        )
        try:
            preview = spaces.extract(parts[-1], blob)
        except HTTPException:
            plan.stats["skipped_files"] += 1
            continue
        if kind == "skills":
            plan.note("skill", parts[1], parts[1], blob.decode("utf-8-sig"))
        else:
            if kind == "shared_files":
                plan.chats.setdefault(
                    cid,
                    dict(
                        id=cid,
                        title=f"Minis · Shared files {1+shared//20}",
                        updated=EPOCH,
                        space_id=None,
                    ),
                )
                shared += 1
            counts[cid] += 1
            plan.files.append(
                dict(
                    id=uid("file", path),
                    chat_id=cid,
                    name=name,
                    body=blob,
                    preview=preview,
                )
            )


def parse(src, selected=CATEGORIES):
    preflight(src)
    plan = Plan()
    with zipfile.ZipFile(src) as z:
        pkg = Package(z)
        plan.stats["encrypted"] = int(pkg.cipher is not None)
        if "chats" in selected:
            chats(pkg, plan)
        skills = set()
        if "skills" in selected:
            for s in pkg.records("skills", "SkillV2"):
                key = identifier(s["id"])
                require(key not in skills)
                if string(s["body"]).strip():
                    plan.note("skill", key, s["name"], s["body"])
                    skills.add(key)
        if "memory" in selected:
            for path in sorted(pkg.names):
                if (
                    path.startswith("data/memory/")
                    and path.endswith(".md")
                    and not private(path_parts(path))
                ):
                    body = pkg.data(path, spaces.MAX_BYTES).decode("utf-8-sig")
                    plan.note("memory", path, path[len("data/memory/") :], body)
        if set(selected) - {"memory"}:
            indexed_files(pkg, plan, selected, skills)
    return plan


def migrate(db, plan, apply=False):
    """One transaction. Existing chat IDs seal their entire history/file subtree."""
    with db.begin() as c:
        if apply:
            c.execute(text("SET LOCAL lock_timeout = '5s'"))
            for lock in (394221, 394222):
                c.execute(text("SELECT pg_advisory_xact_lock(:key)"), dict(key=lock))
            c.execute(
                text(
                    "LOCK TABLE spaces, chats, jobs, space_files, library_entries IN SHARE ROW EXCLUSIVE MODE"
                )
            )
        else:
            c.execute(
                text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            )

        def new(table, entries):
            if not entries:
                return {}
            existing = set(
                c.execute(
                    text(f"SELECT id FROM {table} WHERE id=ANY(:ids)"),
                    dict(ids=list(entries)),
                ).scalars()
            )
            return {k: v for k, v in entries.items() if k not in existing}

        p = Plan(
            folders=new("spaces", plan.folders),
            chats=new("chats", plan.chats),
            notes=new("library_entries", plan.notes),
        )
        p.jobs = [r for r in plan.jobs if r["chat_id"] in p.chats]
        p.files = [r for r in plan.files if r["chat_id"] in p.chats]
        for table, rows in [("jobs", p.jobs), ("space_files", p.files)]:
            require(
                len(new(table, {r["id"]: r for r in rows})) == len(rows),
                "Identifier conflict in the database.",
            )
        counts = p.counts()
        current = c.execute(
            text("SELECT count(*) FROM library_entries WHERE chat_id IS NULL")
        ).scalar_one()
        require(
            not p.notes or current + len(p.notes) <= 200,
            "Not enough space in the global library.",
        )
        current = c.execute(text("SELECT count(*) FROM spaces")).scalar_one()
        require(
            not p.folders or current + len(p.folders) <= 100,
            "Space limit exceeded.",
        )
        n, size = c.execute(
            text("SELECT count(*),coalesce(sum(octet_length(body)),0) FROM space_files")
        ).one()
        require(
            not p.files
            or n + len(p.files) <= 500
            and size + counts["file_bytes"] <= 100 * MIB,
            "Not enough space for files.",
        )
        if apply:
            for rows, sql in [
                (p.folders.values(), "INSERT INTO spaces(id,name) VALUES(:id,:name)"),
                (
                    p.chats.values(),
                    "INSERT INTO chats(id,title,updated,space_id) VALUES(:id,:title,:updated,:space_id)",
                ),
                (
                    p.jobs,
                    "INSERT INTO jobs(id,chat_id,prompt,result,created_at,status) VALUES(:id,:chat_id,:prompt,:result,:created_at,'done')",
                ),
                (
                    p.notes.values(),
                    "INSERT INTO library_entries(id,kind,title,body,enabled,relevant) VALUES(:id,:kind,:title,:body,false,false)",
                ),
                (
                    p.files,
                    "INSERT INTO space_files(id,chat_id,name,body,preview) VALUES(:id,:chat_id,:name,:body,:preview)",
                ),
            ]:
                if rows:
                    c.execute(text(sql), list(rows))
        return counts


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Local transfer from minisbak/1; with no flags, preview without a database.",
        allow_abbrev=False,
    )
    parser.add_argument("archive")
    parser.add_argument(
        "--only",
        choices=CATEGORIES,
        action="append",
        help="May be repeated. chats includes chat files.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--apply", action="store_true", help="Write to PostgreSQL without overwriting."
    )
    mode.add_argument(
        "--check-db",
        action="store_true",
        help="Check conflicts and quotas without writing.",
    )
    args = parser.parse_args(argv)
    try:
        with open(args.archive, "rb") as src:
            require(stat.S_ISREG(os.fstat(src.fileno()).st_mode), "A regular file is required.")
            plan = parse(src, args.only or CATEGORIES)
        report = {"preview": plan.counts()}
        if args.apply or args.check_db:
            url = make_url(os.environ["DATABASE_URL"])
            socket = url.query.get("host")
            unix = (
                url.host is None
                and set(url.query) == {"host"}
                and isinstance(socket, str)
                and socket.startswith("/")
                and "," not in socket
            )
            tcp = not url.query and url.host in ("db", "localhost", "127.0.0.1", "::1")
            require(
                url.drivername == "postgresql+psycopg"
                and (unix or tcp)
                and not any(os.environ.get(k) for k in ("PGHOSTADDR", "PGSERVICE")),
                "Only a local database or db in Compose is allowed.",
            )
            db = create_engine(url, hide_parameters=True)
            try:
                report["inserted" if args.apply else "would_insert"] = migrate(
                    db, plan, args.apply
                )
            finally:
                db.dispose()
        print(json.dumps(report, sort_keys=True))
        return 0
    except Invalid as e:
        print(str(e), file=sys.stderr)
    except Exception:
        # Exceptions can contain a whole document, environment values or SQL parameters.
        print(
            "Error reading, verifying the archive, or connecting to PostgreSQL. Check the backup and configuration.",
            file=sys.stderr,
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())

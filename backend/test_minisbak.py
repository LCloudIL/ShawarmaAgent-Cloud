"""Synthetic packages and a disposable PostgreSQL. No app or user configuration."""

import base64
import hashlib
import hmac
import io
import json
import os
import stat
import struct
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

import pgserver
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import NullPool

import library
import minisbak as mb
import spaces

STAMP = "2025-09-11T10:00:00Z"


def line(**obj):
    return json.dumps(obj, ensure_ascii=False).encode() + b"\n"


def record(t, **data):
    return line(t=t, v=1, d=data)


def msg(order, role, value=None, **extra):
    parts = (
        [{"type": "text", "value": value}]
        if value
        else [{"type": "toolResult", "value": {"output": "not text"}}]
    )
    return record(
        "MessageV2",
        id=str(order),
        sessionId="s",
        createdAt=STAMP,
        role=role,
        sortOrder=order,
        parts=parts,
        **extra,
    )


def files():
    items = {
        "data/folders.jsonl": record("FolderV2", id="f", name="Work"),
        "data/sessions.jsonl": record(
            "SessionV2",
            session=dict(id="s", folderId="f", title="Chat", updatedAt=STAMP),
            memoryEnabled=True,
        ),
        "data/sessions-0002.jsonl": record(
            "SessionV2", id="legacy", title="Android", updatedAt=STAMP
        ),
        "data/messages.jsonl": msg(2, "assistant", "answer", reasoningContent="hidden")
        + msg(1, "user", "question", createdAtMs=1757584800123),
        "data/messages-0002.jsonl": msg(3, "user")
        + msg(4, "assistant", "continuation")
        + msg(5, "user", "/sh not-run"),
        "data/memory/GLOBAL.md": "preferences".encode(),
        "data/memory/\u0434\u0435\u043d\u044c.md": b"a" * 16001,
        "data/skills.jsonl": record(
            "SkillV2", id="linux", name="Name", body="Text", isEnabled=True
        ),
        "files.index.jsonl": b"",
        "secrets.json": b"not parsed",
        "data/provider_config.json": b"not parsed",
        "data/env_vars.json": b"not parsed",
    }
    for kind, path, blob in [
        ("chats", "chats/s/docs/demo.txt", b"hello"),
        ("shared_files", "shared/demo.txt", b"hello"),
        ("skills", "skills/android/SKILL.md", b"---\nname: demo\n---\n# note"),
        ("skills", "skills/linux/SKILL.md", b"ignored"),
        ("skills", "skills/linux/run.py", b"ignored"),
        ("shared_files", "shared/passwords.txt", b"ignored"),
        ("chats", "chats/s/image.png", b"ignored"),
    ]:
        sha = hashlib.sha256(blob).hexdigest()
        items["files.index.jsonl"] += line(
            path=path, category=kind, size=len(blob), sha256=sha
        )
        items[f"blobs/{sha[:2]}/{sha}"] = blob
    return items


def archive(items=None, encrypt=False, edit=None, **overrides):
    items = items if items is not None else files()
    manifest = {"format": "minisbak/1", "created_at": STAMP}
    if encrypt:
        # Independent fixture encoder: RFC 5869 expand for exactly one SHA256 block.
        salt = bytes(range(16))
        master = hashlib.pbkdf2_hmac("sha256", "test".encode(), salt, 600000)
        root = hmac.digest(b"", master, "sha256")

        def sub(k):
            return hmac.digest(root, b"minisbak/" + k + b"\x01", "sha256")

        def seal(name, data):
            out = b"MBK1"
            for index, start in enumerate(range(0, len(data), 4096)):
                nonce = os.urandom(12)
                sealed = nonce + AESGCM(sub(b"data")).encrypt(
                    nonce, data[start : start + 4096], f"{name}#{index}".encode()
                )
                out += struct.pack(">I", len(sealed)) + sealed
            return out

        items = {
            key + ".enc": seal(key + ".enc", value) for key, value in items.items()
        }
        manifest["encryption"] = dict(
            scheme="minisbak-enc/1",
            kdf=dict(
                alg="pbkdf2-hmac-sha256",
                salt=base64.b64encode(salt).decode(),
                iterations=600000,
            ),
            verifier=base64.b64encode(
                hmac.digest(sub(b"verify"), b"minisbak-v1", "sha256")[:16]
            ).decode(),
        )
    manifest["integrity"] = {k: hashlib.sha256(v).hexdigest() for k, v in items.items()}
    manifest.update(overrides)
    items["manifest.json"] = line(**manifest)
    if encrypt:
        items["manifest.mac"] = base64.b64encode(
            hmac.digest(sub(b"mac"), items["manifest.json"], "sha256")
        )
    if edit:
        edit(items)
    src = io.BytesIO()
    with zipfile.ZipFile(src, "w", zipfile.ZIP_DEFLATED) as z:
        for k, v in items.items():
            z.writestr(k, v)
    return src


class PackageTests(unittest.TestCase):
    def test_selective(self):
        orig = zipfile.ZipFile.open

        def safe(z, info, *args, **kwargs):
            self.assertNotIn(
                info.filename,
                (
                    "secrets.json",
                    "data/provider_config.json",
                    "data/env_vars.json",
                    "files.index.jsonl",
                ),
            )
            return orig(z, info, *args, **kwargs)

        src = archive()
        with patch.object(zipfile.ZipFile, "open", safe):
            p = mb.parse(src, ["memory"])
        self.assertEqual(p.counts()["memory"], 3)
        self.assertFalse(p.chats or p.files or p.jobs)

    def test_crypto(self):
        src = archive(encrypt=True)
        with patch.object(mb, "prompt_password", return_value="test"):
            self.assertEqual(mb.parse(src).files, mb.parse(archive()).files)
            for edit in [
                lambda a: a.pop("manifest.mac"),
                lambda a: a.update({"manifest.json": a["manifest.json"] + b" "}),
                lambda a: a.update({"data/messages.jsonl.enc": b"MBK1"}),
            ]:
                with self.assertRaises(mb.Invalid):
                    mb.parse(archive(encrypt=True, edit=edit))
        with patch.object(
            mb, "prompt_password", return_value="wrong"
        ), self.assertRaises(mb.Invalid):
            mb.parse(src)

    def test_bad_packages(self):
        for override in [
            dict(format="minisbak/2"),
            dict(integrity={}),
            dict(min_reader="future"),
        ]:
            with self.assertRaises(mb.Invalid):
                mb.parse(archive(**override))
        for path in [
            "../note",
            "/absolute",
            "C:/note",
            "folder/../note",
            "a\\b",
            "x//y",
        ]:
            with self.assertRaises(mb.Invalid):
                mb.parse(archive({path: b""}))
            with self.assertRaises(mb.Invalid):
                mb.parse(
                    archive(
                        {
                            "files.index.jsonl": line(
                                path="shared/" + path, category="shared_files"
                            )
                        }
                    )
                )

        def symlink(items):
            entry = zipfile.ZipInfo("data/memory/link.md")
            entry.external_attr = (stat.S_IFLNK | 0o777) << 16
            items[entry] = b"unreadable"

        with self.assertRaises(mb.Invalid):
            mb.parse(archive(edit=symlink))
        with self.assertRaises(mb.Invalid):
            mb.parse(archive(edit=lambda a: a.pop("data/messages.jsonl")))
        with self.assertRaises(mb.Invalid):
            mb.parse(archive({"data/sessions-0002.jsonl": b""}))
        with self.assertRaises(mb.Invalid):
            mb.parse(archive({"data/messages.jsonl": msg(1, "user", "orphan")}))
        with self.assertRaises(mb.Invalid):
            mb.parse(archive({"data/messages.jsonl": b"a" * (2 * mb.MIB + 1)}))
        with patch.object(mb, "MAX_MEMBER", 2048), self.assertRaises(mb.Invalid):
            mb.parse(archive({"unused": b"a" * 2049}))
        with patch.object(mb, "MAX_ZIP", 5000), self.assertRaises(mb.Invalid):
            mb.parse(archive({"unused": b"a" * 5001}))
        corrupt = files()
        key = next(k for k, v in corrupt.items() if v == b"hello")
        corrupt[key] = b"other"
        with self.assertRaises(mb.Invalid):
            mb.parse(archive(corrupt))

    def test_preview_offline_and_sanitized_errors(self):
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp, patch.object(
            mb, "create_engine", side_effect=AssertionError
        ), redirect_stdout(out), redirect_stderr(out):
            path = os.path.join(tmp, "private_filename")
            with open(path, "wb") as f:
                f.write(archive().getvalue())
            self.assertEqual(mb.main([path]), 0)
            self.assertEqual(json.loads(out.getvalue())["preview"]["turns"], 2)
            with open(path, "wb") as f:
                f.write(archive({"data/messages.jsonl": b"private_message"}).getvalue())
            self.assertEqual(mb.main([path, "--apply"]), 1)
        for s in ("private", "question", "not parsed", "answer"):
            self.assertNotIn(s, out.getvalue())


class DatabaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.uri = pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        cls.db = create_engine(cls.uri, poolclass=NullPool)
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            c.execute(
                text(
                    "CREATE TABLE chats(id text PRIMARY KEY,title text NOT NULL,updated timestamptz)"
                )
            )
            c.execute(
                text(
                    """CREATE TABLE jobs(seq bigserial PRIMARY KEY,id text UNIQUE NOT NULL,chat_id text NOT NULL REFERENCES chats,
                         prompt text NOT NULL,result text,created_at timestamptz,status text NOT NULL)"""
                )
            )
            spaces.init(c)
            library.init(c)

    def setUp(self):
        with self.db.begin() as c:
            c.execute(text("TRUNCATE spaces,chats,library_entries CASCADE"))
        self.plan = mb.parse(archive())

    def test_idempotent(self):
        preview = mb.migrate(self.db, self.plan)
        self.assertEqual(
            (
                preview["turns"],
                preview["chats"],
                preview["folders"],
                preview["skill"],
                preview["files"],
            ),
            (2, 3, 1, 2, 2),
        )
        with self.db.connect() as c:
            self.assertEqual(c.execute(text("SELECT count(*) FROM chats")).scalar(), 0)
        self.assertEqual(mb.migrate(self.db, self.plan, True), preview)
        with self.db.begin() as c:
            self.assertEqual(
                c.execute(
                    text(
                        "SELECT title,name FROM chats JOIN spaces ON space_id=spaces.id"
                    )
                ).one(),
                ("Chat", "Work"),
            )
            self.assertEqual(
                c.execute(
                    text("SELECT prompt,result,status FROM jobs ORDER BY seq")
                ).all(),
                [
                    ("question", "answer\n\ncontinuation", "done"),
                    ("/sh not-run", "", "done"),
                ],
            )
            self.assertEqual(
                c.execute(text("SELECT created_at FROM jobs ORDER BY seq LIMIT 1"))
                .scalar()
                .microsecond,
                123000,
            )
            self.assertEqual(
                c.execute(
                    text(
                        "SELECT count(*) FROM library_entries WHERE enabled OR relevant"
                    )
                ).scalar(),
                0,
            )
            self.assertEqual(
                c.execute(
                    text(
                        "SELECT count(*) FROM space_files WHERE excerpt='' AND preview='hello'"
                    )
                ).scalar(),
                2,
            )
            c.execute(text("UPDATE chats SET title='edited'"))
            c.execute(text("UPDATE library_entries SET body='edited'"))
            c.execute(text("UPDATE jobs SET result='edited'"))
        self.assertFalse(any(mb.migrate(self.db, self.plan, True).values()))
        with self.db.connect() as c:
            for col, table in [
                ("title", "chats"),
                ("body", "library_entries"),
                ("result", "jobs"),
            ]:
                self.assertEqual(
                    c.execute(text(f"SELECT DISTINCT {col} FROM {table}")).scalar_one(),
                    "edited",
                )

    def test_local_cli(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, DATABASE_URL=self.uri
        ):
            os.environ.pop("PGSERVICE", None)
            os.environ.pop("PGHOSTADDR", None)
            path = os.path.join(tmp, "synthetic.minisbak")
            with open(path, "wb") as f:
                f.write(archive().getvalue())
            for flag, label, n in [
                ("--check-db", "would_insert", 2),
                ("--apply", "inserted", 2),
                ("--apply", "inserted", 0),
            ]:
                out = io.StringIO()
                with redirect_stdout(out):
                    self.assertEqual(mb.main([path, flag, "--only", "chats"]), 0)
                self.assertEqual(json.loads(out.getvalue())[label]["turns"], n)
            with patch.dict(
                os.environ, DATABASE_URL="postgresql+psycopg://remote.invalid/test"
            ), patch.object(
                mb, "create_engine", side_effect=AssertionError
            ), redirect_stderr(
                io.StringIO()
            ):
                self.assertEqual(mb.main([path, "--check-db"]), 1)
                mb.create_engine.assert_not_called()

    def test_rollback_and_limits(self):
        self.plan.files[-1]["name"] = None
        with self.assertRaises(IntegrityError):
            mb.migrate(self.db, self.plan, True)
        with self.db.begin() as c:
            self.assertEqual(c.execute(text("SELECT count(*) FROM chats")).scalar(), 0)
            c.execute(
                text(
                    "INSERT INTO spaces SELECT n::text,'existing' FROM generate_series(1,100) n"
                )
            )
        with self.assertRaises(mb.Invalid):
            mb.migrate(self.db, mb.parse(archive()), True)


if __name__ == "__main__":
    unittest.main()

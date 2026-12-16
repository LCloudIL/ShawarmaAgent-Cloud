"""Single-owner workspace. Only selected immutable copies cross into the runner."""

import base64
import json
import os
import re
import stat
import time
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import text

LIMIT = 65536
TOTAL = 4 * LIMIT
COUNT = 16
CHECKPOINTS = 8
TIMEOUTS = (8, 60, 120)
# Runner only claims requests up to 19 s old. Allow 3 more for cleanup/IPC.
IPC_MARGIN = 22
WIRE = 1048576
# Labels may contain Latin, Cyrillic, and Ukrainian letters (ranges escaped).
LABEL = re.compile(r"[a-zA-Z0-9\u0430-\u044f\u0410-\u042f\u0451\u0401\u0456\u0406\u0457\u0407\u0454\u0404\u0491\u0490][a-zA-Z0-9\u0430-\u044f\u0410-\u042f\u0451\u0401\u0456\u0406\u0457\u0407\u0454\u0404\u0491\u0490_.-]{0,63}")


def names(items):
    if len(items) > COUNT or len(items) != len(set(items)):
        raise ValueError("Too many or duplicate names")
    for name in items:
        if not LABEL.fullmatch(name) or ".." in name or name.endswith("."):
            raise ValueError("Bad name")
    return items


def checked_files(values):
    if not isinstance(values, dict):
        raise ValueError("Expected files")
    names(values)
    size = 0
    for encoded in values.values():
        if not isinstance(encoded, str) or len(encoded) > 87384:
            raise ValueError("Bad file")
        data = base64.b64decode(encoded, validate=True)
        size += len(data)
        if (
            len(data) > LIMIT
            or size > TOTAL
            or base64.b64encode(data).decode() != encoded
        ):
            raise ValueError("Bad size or encoding")
    return values


class Version(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=0, le=2**53 - 1)


class Workspace(Version):
    files: dict[str, str] = Field(max_length=COUNT)
    check_files = field_validator("files")(checked_files)


class Checkpoint(Version):
    name: str = Field(min_length=1, max_length=64)

    @field_validator("name")
    @classmethod
    def check_name(cls, name):
        names([name])
        return name


def _timeout(value):
    if type(value) is not int or value not in TIMEOUTS:
        raise ValueError("Bad timeout")
    return value


class Run(Version):
    language: Literal["python", "js", "sh"]
    timeout_seconds: int = 8
    check_timeout = field_validator("timeout_seconds")(_timeout)
    code: str = Field(min_length=1, max_length=LIMIT)
    inputs: list[str] = Field(max_length=COUNT)
    outputs: list[str] = Field(max_length=COUNT)
    sync: list[str] = Field(default_factory=list, max_length=COUNT)
    check_names = field_validator("inputs", "outputs", "sync")(names)

    @field_validator("sync")
    @classmethod
    def check_sync(cls, value, info):
        if not set(value).issubset(info.data.get("outputs", [])):
            raise ValueError("Sync only requested outputs")
        return value

    @field_validator("code")
    @classmethod
    def check_code(cls, value):
        if not value.strip() or "\x00" in value or len(value.encode()) > LIMIT:
            raise ValueError("Bad code")
        return value


def q(c, statement, **args):
    return c.execute(text(statement), args)


def init(c):
    q(
        c,
        """CREATE TABLE IF NOT EXISTS lab_spaces (
        chat_id text PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        version bigint NOT NULL, files text NOT NULL)""",
    )
    q(
        c,
        """CREATE TABLE IF NOT EXISTS lab_runs (
        job_id text PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
        chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        language text NOT NULL, code text NOT NULL, inputs text NOT NULL,
        requested text NOT NULL, claimed boolean NOT NULL DEFAULT false,
        exit_code integer, artifacts text NOT NULL DEFAULT '{}')""",
    )
    q(c, "CREATE INDEX IF NOT EXISTS lab_chat ON lab_runs(chat_id)")
    # Separate optional record: old snapshots and slash commands never sync.
    q(
        c,
        """CREATE TABLE IF NOT EXISTS lab_sync (
        job_id text PRIMARY KEY REFERENCES lab_runs(job_id) ON DELETE CASCADE,
        base_version bigint NOT NULL, selected text NOT NULL, outcome text)""",
    )
    # Sidecar keeps upgrades additive; pre-upgrade jobs retain the short limit.
    q(
        c,
        """CREATE TABLE IF NOT EXISTS lab_timing (
        job_id text PRIMARY KEY REFERENCES lab_runs(job_id) ON DELETE CASCADE,
        timeout_seconds integer NOT NULL CHECK(timeout_seconds IN (8,60,120)),
        sent_ms bigint, duration_ms bigint)""",
    )
    q(
        c,
        """CREATE TABLE IF NOT EXISTS lab_checkpoints (
        id text PRIMARY KEY, chat_id text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        name text NOT NULL, base_version bigint NOT NULL, files text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (chat_id,name))""",
    )


def _space(c, cid, lock=False):
    if not q(
        c,
        "SELECT id FROM chats WHERE id=:cid" + (" FOR UPDATE" if lock else ""),
        cid=cid,
    ).first():
        raise HTTPException(404, "Chat not found.")
    row = q(
        c, "SELECT version,files FROM lab_spaces WHERE chat_id=:cid", cid=cid
    ).first()
    return (
        dict(version=row.version, files=json.loads(row.files))
        if row
        else dict(version=0, files={})
    )


def _current(c, cid, version):
    space = _space(c, cid, True)
    if version != space["version"]:
        raise HTTPException(409, "Files changed in another window. Refresh the list.")
    return space["files"]


_JOIN = " FROM lab_runs r JOIN jobs j ON j.id=r.job_id AND j.chat_id=r.chat_id WHERE r.chat_id=:cid "


def _snapshot(c, cid, jid, run, inputs):
    q(
        c,
        """INSERT INTO lab_runs(job_id,chat_id,language,code,inputs,requested)
        VALUES (:jid,:cid,:lang,:code,:inputs,:requested)""",
        jid=jid,
        cid=cid,
        lang=run.language,
        code=run.code,
        inputs=json.dumps(inputs),
        requested=json.dumps(run.outputs),
    )
    q(
        c,
        "INSERT INTO lab_timing(job_id,timeout_seconds) VALUES(:jid,:seconds)",
        jid=jid,
        seconds=run.timeout_seconds,
    )
    if run.sync:
        q(
            c,
            """INSERT INTO lab_sync(job_id,base_version,selected)
            VALUES(:jid,:v,:selected)""",
            jid=jid,
            v=run.version,
            selected=json.dumps(run.sync),
        )
    # Never prune work which might still start. Keep the regular chat transcript.
    q(
        c,
        """DELETE FROM lab_runs WHERE chat_id=:cid AND job_id IN (SELECT r.job_id"""
        + _JOIN
        + " AND j.status NOT IN ('queued','running') ORDER BY j.seq DESC OFFSET 20)",
        cid=cid,
    )


def _store(c, cid, version, files):
    # Caller holds the chat lock and checked the base version.
    q(
        c,
        """INSERT INTO lab_spaces(chat_id,version,files) VALUES (:cid,:v,:files)
        ON CONFLICT(chat_id) DO UPDATE SET version=excluded.version,files=excluded.files""",
        cid=cid,
        v=version + 1,
        files=json.dumps(files),
    )


def finalize(c, cid, jid, status):
    """In the transaction that just won running -> done. Never in execute()."""
    if status != "done":
        return
    row = q(
        c,
        """SELECT s.base_version,s.selected,r.artifacts,r.requested
        FROM lab_sync s JOIN lab_runs r ON r.job_id=s.job_id
        JOIN jobs j ON j.id=r.job_id AND j.chat_id=r.chat_id
        WHERE s.job_id=:jid AND r.chat_id=:cid AND j.status='done'
        AND r.claimed AND r.exit_code=0 AND s.outcome IS NULL FOR UPDATE""",
        cid=cid,
        jid=jid,
    ).first()
    if not row:
        return
    space = _space(c, cid, True)
    selected = json.loads(row.selected)
    artifacts = checked_files(json.loads(row.artifacts))
    if space["version"] != row.base_version:
        outcome = "conflict"
    elif (
        not selected
        or not set(selected).issubset(artifacts)
        or not set(selected).issubset(json.loads(row.requested))
    ):
        outcome = "missing"
    else:
        # All or nothing, including when a new file would exceed chat quotas.
        files = {**space["files"], **{k: artifacts[k] for k in selected}}
        try:
            checked_files(files)
        except ValueError:
            outcome = "limit"
        else:
            _store(c, cid, row.base_version, files)
            outcome = "saved"
    q(
        c,
        "UPDATE lab_sync SET outcome=:outcome WHERE job_id=:jid",
        outcome=outcome,
        jid=jid,
    )


# Cancellation and watchdog timeouts can bypass the normal completion hook.
_SYNC_FIELDS = """, s.base_version AS sync_version,
    CASE WHEN s.job_id IS NULL THEN NULL
         WHEN j.status IN ('queued','running') THEN 'pending'
         WHEN j.status='done' THEN coalesce(s.outcome,'skipped')
         ELSE 'skipped' END AS sync_status"""
_TIMING = ", coalesce(t.timeout_seconds,8) AS timeout_seconds,t.sent_ms,t.duration_ms"
_LOG = """ FROM lab_runs r JOIN jobs j ON j.id=r.job_id AND j.chat_id=r.chat_id
    LEFT JOIN lab_timing t ON t.job_id=r.job_id
    LEFT JOIN lab_sync s ON s.job_id=r.job_id WHERE r.chat_id=:cid """


def _timing(row):
    # Running time includes spool wait; only the runner knows execution duration.
    elapsed = None
    if row.status == "running" and row.sent_ms is not None:
        elapsed = max(0, time.time_ns() // 1_000_000 - row.sent_ms)
    return dict(
        timeout_seconds=row.timeout_seconds,
        elapsed_ms=elapsed,
        duration_ms=row.duration_ms,
    )


def _checkpoints(c, cid):
    return [
        dict(
            id=r.id,
            name=r.name,
            version=r.base_version,
            created_at=r.created_at,
            names=list(json.loads(r.files)),
        )
        for r in q(
            c,
            """SELECT * FROM lab_checkpoints WHERE chat_id=:cid
                ORDER BY created_at DESC, id""",
            cid=cid,
        )
    ]


def install(app, db, owner):
    api = APIRouter(prefix="/api/lab/{cid}", dependencies=[Depends(owner)])

    @api.get("")
    def get(cid: str):
        with db.connect() as c:
            return dict(
                **_space(c, cid),
                enabled=os.getenv("ENABLE_COMPUTE") == "1",
                checkpoints=_checkpoints(c, cid),
            )

    @api.post("/checkpoints", status_code=201)
    def capture(cid: str, body: Checkpoint):
        with db.begin() as c:
            files = checked_files(_current(c, cid, body.version))
            if not files:
                raise HTTPException(422, "Save at least one file first.")
            records = _checkpoints(c, cid)
            if len(records) >= CHECKPOINTS:
                raise HTTPException(409, "There are already 8 checkpoints. Delete one you do not need.")
            if any(r["name"].casefold() == body.name.casefold() for r in records):
                raise HTTPException(409, "Choose a different checkpoint name.")
            q(
                c,
                """INSERT INTO lab_checkpoints(id,chat_id,name,base_version,files)
                    VALUES (:id,:cid,:name,:v,:files)""",
                id=uuid4().hex,
                cid=cid,
                name=body.name,
                v=body.version,
                files=json.dumps(files),
            )
            return _checkpoints(c, cid)

    @api.post("/checkpoints/{key}/restore")
    def restore(cid: str, key: str, body: Version):
        with db.begin() as c:
            _current(c, cid, body.version)
            raw = q(
                c,
                "SELECT files FROM lab_checkpoints WHERE chat_id=:cid AND id=:id",
                cid=cid,
                id=key,
            ).scalar()
            if raw is None:
                raise HTTPException(404, "Checkpoint not found. Refresh the list.")
            files = checked_files(json.loads(raw))
            # Never rewind the version: late writes (including sync) must conflict.
            _store(c, cid, body.version, files)
            return dict(
                version=body.version + 1, files=files, checkpoints=_checkpoints(c, cid)
            )

    @api.delete("/checkpoints/{key}")
    def discard(cid: str, key: str, body: Version):
        with db.begin() as c:
            _current(c, cid, body.version)
            if not q(
                c,
                "DELETE FROM lab_checkpoints WHERE chat_id=:cid AND id=:id",
                cid=cid,
                id=key,
            ).rowcount:
                raise HTTPException(404, "Checkpoint not found. Refresh the list.")
            return _checkpoints(c, cid)

    @api.put("")
    def save(cid: str, body: Workspace):
        with db.begin() as c:
            _current(c, cid, body.version)
            _store(c, cid, body.version, body.files)
        return {"version": body.version + 1}

    @api.post("/runs", status_code=202)
    def submit(cid: str, body: Run):
        if os.getenv("ENABLE_COMPUTE") != "1":
            raise HTTPException(503, "Compute container is disabled.")
        jid = uuid4().hex
        with db.begin() as c:
            current = _current(c, cid, body.version)
            if not set(body.inputs).issubset(current):
                raise HTTPException(422, "Check the input file names.")
            if (
                q(
                    c,
                    "SELECT count(*)" + _JOIN + " AND j.status IN ('queued','running')",
                    cid=cid,
                ).scalar()
                >= 3
            ):
                raise HTTPException(
                    409, "Wait for one of the three runs to finish."
                )
            # No code in the dispatcher placeholder. Missing snapshot must fail closed.
            q(
                c,
                "INSERT INTO jobs(id,chat_id,prompt) VALUES(:jid,:cid,:prompt)",
                jid=jid,
                cid=cid,
                prompt="/" + body.language,
            )
            _snapshot(c, cid, jid, body, {k: current[k] for k in body.inputs})
            q(c, "UPDATE chats SET updated=now() WHERE id=:cid", cid=cid)
        return {"id": jid}

    @api.get("/runs")
    def runs(cid: str):
        with db.connect() as c:
            return [
                dict(r, **_timing(r))
                for r in q(
                    c,
                    "SELECT j.id,j.created_at,j.status,r.language,r.exit_code"
                    + ", CASE WHEN r.language='sh' THEN substr(r.code,1,96) END AS preview"
                    + _SYNC_FIELDS
                    + _TIMING
                    + _LOG
                    + " ORDER BY j.seq DESC LIMIT 24",
                    cid=cid,
                ).mappings()
            ]

    @api.get("/runs/{jid}")
    def detail(cid: str, jid: str):
        with db.connect() as c:
            row = q(
                c,
                "SELECT j.status,j.result,r.*,s.selected"
                + _SYNC_FIELDS
                + _TIMING
                + _LOG
                + " AND j.id=:jid",
                cid=cid,
                jid=jid,
            ).first()
            if not row:
                raise HTTPException(404, "Run not found.")
            return dict(
                id=jid,
                **_timing(row),
                language=row.language,
                code=row.code,
                status=row.status,
                result=row.result,
                exit_code=row.exit_code,
                sync=json.loads(row.selected) if row.selected else [],
                sync_version=row.sync_version,
                sync_status=row.sync_status,
                inputs=json.loads(row.inputs),
                outputs=json.loads(row.requested),
                artifacts=json.loads(row.artifacts) if row.status == "done" else {},
            )

    @app.get("/api/lab/file/{cid}/{name}")
    def download_file(cid: str, name: str, auth=Depends(owner)):
        try:
            names([name])
        except ValueError:
            raise HTTPException(400, "Invalid file name.")
        with db.connect() as c:
            files = _space(c, cid)["files"]
        encoded = files.get(name)
        if not encoded:
            raise HTTPException(404, "File not found.")
        raw = base64.b64decode(encoded)
        ext = os.path.splitext(name)[1].lower()
        media = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
            ".csv": "text/csv; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".txt": "text/plain; charset=utf-8",
            ".md": "text/markdown; charset=utf-8",
            ".py": "text/plain; charset=utf-8",
        }.get(ext, "application/octet-stream")
        disposition = "inline" if media.startswith("image/") else f'attachment; filename="{name}"'
        return Response(
            content=raw,
            media_type=media,
            headers={
                "Content-Disposition": disposition,
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store",
            },
        )

    app.include_router(api)


def _exchange(payload):
    """Private spool. The runner atomically claims a job before opening it."""
    timeout = _timeout(payload.get("timeout_seconds", 8))
    token = uuid4().hex
    data = json.dumps(dict(payload, id=token, protocol=2), ensure_ascii=False).encode()
    if len(data) > WIRE:
        raise ValueError("Size")
    tmp, job, result = [token + suffix for suffix in (".tmp", ".job", ".result")]
    root = os.open("/ipc", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fd = os.open(
            tmp,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
            0o640,
            dir_fd=root,
        )
        with os.fdopen(fd, "wb") as f:
            os.fchmod(fd, 0o640)
            f.write(data)
        os.rename(tmp, job, src_dir_fd=root, dst_dir_fd=root)
        deadline = time.monotonic() + timeout + IPC_MARGIN
        while time.monotonic() < deadline:
            try:
                fd = os.open(
                    result, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root
                )
            except FileNotFoundError:
                time.sleep(0.2)
                continue
            with os.fdopen(fd, "rb") as f:
                st = os.fstat(fd)
                if (
                    not stat.S_ISREG(st.st_mode)
                    or st.st_nlink != 1
                    or st.st_uid != 0
                    or st.st_size > WIRE
                ):
                    raise ValueError("Invalid response")
                answer = json.loads(f.read(WIRE + 1))
            if answer["id"] != token or answer["protocol"] != 2:
                raise ValueError("Invalid response")
            return answer
        raise TimeoutError()
    finally:
        try:
            for name in (tmp, job, result):
                try:
                    os.unlink(name, dir_fd=root)
                except FileNotFoundError:
                    pass
        finally:
            os.close(root)


def _check_reply(reply, requested):
    rc, output = reply["exit"], reply["output"]
    artifacts = checked_files(reply["files"])
    if (
        type(rc) is not int
        or not -255 <= rc <= 255
        or not isinstance(output, str)
        or len(output) > 24576
    ):
        raise ValueError("Invalid result")
    if not set(artifacts).issubset(requested) or (rc and artifacts):
        raise ValueError("Unexpected files")
    output = re.sub(r"`{3,}", lambda m: " ".join(m.group()), output.replace("\x00", ""))
    return rc, output, artifacts



def _platform_gate(db, cid, tool, summary=""):
    """RC4 permissions + internet mode. Default policy is auto/off, so
    existing installs behave exactly as RC3 until the owner opts in.
    Returns extra env (proxy) for the runner payload."""
    try:
        import platform_rc4
    except Exception:
        return {}
    try:
        decision = platform_rc4.check(db, cid, tool, summary)
    except Exception:
        return {}
    if decision == "deny":
        raise ValueError(f"Action denied by the permissions policy ({tool})")
    if decision == "approval":
        aid = platform_rc4.request_approval(db, cid, tool, summary)
        try:
            import notify
            notify.deliver_event(db, cid, "approval")
        except Exception:
            pass
        raise ValueError(
            f"Owner approval required ({tool}). "
            f"Request {aid} — approve it in Platform → Permissions and retry.")
    env = {}
    try:
        mode = platform_rc4.effective_internet_mode(db, cid)
    except Exception:
        mode = "off"
    if mode in ("packages", "full"):
        token = platform_rc4.issue_egress_token(db, cid, mode)
        if token:
            env = platform_rc4.proxy_env(token)
    elif mode == "approval":
        # Approval mode requires an explicit grant regardless of the
        # internet tool rule (which defaults to auto).
        if platform_rc4.consume_grant(db, cid, "internet"):
            token = platform_rc4.issue_egress_token(db, cid, "full")
            if token:
                env = platform_rc4.proxy_env(token)
        else:
            aid = platform_rc4.request_approval(db, cid, "internet", summary)
            try:
                import notify
                notify.deliver_event(db, cid, "approval")
            except Exception:
                pass
            raise ValueError(
                "Internet for the runner requires owner approval. "
                f"Request {aid} — approve it in Platform → Permissions and retry.")
    return env


def execute(db, cid, jid, language, code):
    with db.begin() as c:
        _space(c, cid, True)
        if not q(
            c,
            "SELECT id FROM jobs WHERE chat_id=:cid AND id=:jid AND status='running' FOR UPDATE",
            cid=cid,
            jid=jid,
        ).first():
            raise ValueError("Job unavailable")
        row = q(
            c,
            """SELECT r.*,coalesce(t.timeout_seconds,8) AS timeout_seconds
            FROM lab_runs r LEFT JOIN lab_timing t ON t.job_id=r.job_id
            WHERE r.chat_id=:cid AND r.job_id=:jid""",
            cid=cid,
            jid=jid,
        ).first()
        if row:
            if row.claimed or language != row.language or code:
                raise ValueError("Invalid snapshot")
            inputs = checked_files(json.loads(row.inputs))
            run = Run(
                version=0,
                language=language,
                code=row.code,
                timeout_seconds=row.timeout_seconds,
                inputs=list(inputs),
                outputs=json.loads(row.requested),
            )
        else:
            # Existing slash commands have no implicit access to saved files.
            inputs = {}
            run = Run(version=0, language=language, code=code, inputs=[], outputs=[])
            _snapshot(c, cid, jid, run, inputs)
        q(
            c,
            "UPDATE lab_runs SET claimed=true WHERE job_id=:jid AND chat_id=:cid",
            jid=jid,
            cid=cid,
        )
        q(
            c,
            "UPDATE lab_timing SET sent_ms=:sent WHERE job_id=:jid",
            jid=jid,
            sent=time.time_ns() // 1_000_000,
        )
    proxy_env = _platform_gate(db, cid, {"python": "python", "js": "js", "sh": "shell"}[language],
                               f"/{language} in chat")
    payload = dict(language=language, code=run.code, inputs=inputs, outputs=run.outputs)
    if run.timeout_seconds != 8:
        payload["timeout_seconds"] = run.timeout_seconds
    try:
        import env_vars

        with db.connect() as ec:
            user_env = env_vars.sandbox_env(ec)
        merged_env = dict(user_env)
        merged_env.update(proxy_env)
        if merged_env:
            payload["env"] = merged_env
    except ValueError:
        raise
    except Exception:
        user_env = {}
        if proxy_env:
            payload["env"] = proxy_env
    reply = _exchange(payload)
    rc, output, artifacts = _check_reply(reply, run.outputs)
    if user_env:
        for secret_val in user_env.values():
            if secret_val and len(secret_val) >= 6 and secret_val in output:
                output = output.replace(secret_val, "[redacted]")
    duration = reply.get("duration_ms")
    if duration is not None and (
        type(duration) is not int or not 0 <= duration <= 2**31 - 1
    ):
        raise ValueError("Invalid duration")
    with db.begin() as c:
        if not q(
            c,
            "SELECT id FROM jobs WHERE chat_id=:cid AND id=:jid AND status='running' FOR UPDATE",
            cid=cid,
            jid=jid,
        ).first():
            raise ValueError("Job stopped")
        q(
            c,
            "UPDATE lab_timing SET duration_ms=:duration WHERE job_id=:jid",
            jid=jid,
            duration=duration,
        )
        q(
            c,
            """UPDATE lab_runs SET exit_code=:rc,artifacts=:files
             WHERE chat_id=:cid AND job_id=:jid""",
            rc=rc,
            files=json.dumps(artifacts),
            cid=cid,
            jid=jid,
        )
        if rc == 125:
            try:
                import monitor

                monitor.record_event(
                    c,
                    "compute",
                    "Insufficient sandbox resources (EAGAIN/ENOMEM). Increase RUNNER_PIDS / RUNNER_MEM.",
                    jid,
                )
            except Exception:
                pass
    message = f"Exit code: {rc}\n```text\n{output}\n```"
    if not rc and run.outputs:
        message += "\nFiles in the Lab: " + (", ".join(artifacts) or "none")
        missing = [k for k in run.outputs if k not in artifacts]
        if missing:
            message += "\nNot found or rejected: " + ", ".join(missing)
    return rc, message


def agent_list_files(db, cid):
    with db.connect() as c:
        space = _space(c, cid)
    items = []
    for name, encoded in sorted(space["files"].items()):
        try:
            size = len(base64.b64decode(encoded))
        except Exception:
            size = 0
        items.append({"name": name, "bytes": size})
    return {"files": items, "count": len(items), "version": space["version"]}


def agent_read_file(db, cid, name):
    names([name])
    with db.connect() as c:
        files = _space(c, cid)["files"]
    if name not in files:
        raise ValueError(f"File not found: {name}")
    raw = base64.b64decode(files[name])
    return {
        "name": name,
        "bytes": len(raw),
        "content": raw[:24000].decode("utf-8", "replace"),
        "truncated": len(raw) > 24000,
    }


def agent_write_file(db, cid, name, content):
    _platform_gate(db, cid, "files", f"writing file {name}")
    names([name])
    if not isinstance(content, str):
        raise ValueError("Text content expected")
    raw = content.encode("utf-8")
    if len(raw) > LIMIT:
        raise ValueError(f"File exceeds the {LIMIT} byte limit")
    encoded = base64.b64encode(raw).decode("ascii")
    with db.begin() as c:
        space = _space(c, cid, True)
        files = dict(space["files"])
        files[name] = encoded
        checked_files(files)
        _store(c, cid, space["version"], files)
    return {"name": name, "bytes": len(raw), "saved": True}


def run_agent_tool(
    db,
    cid,
    language,
    code,
    *,
    inputs=None,
    outputs=None,
    timeout_seconds=60,
    sync=True,
):
    if os.getenv("ENABLE_COMPUTE") != "1":
        raise ValueError("Compute container is disabled (ENABLE_COMPUTE != 1)")
    if language not in ("python", "js", "sh"):
        raise ValueError("Only python, sh, js are supported")
    if not isinstance(code, str) or not code.strip() or "\x00" in code:
        raise ValueError("Empty or invalid code")
    if len(code.encode("utf-8")) > LIMIT:
        raise ValueError(f"Code exceeds the {LIMIT} byte limit")
    if timeout_seconds not in TIMEOUTS:
        timeout_seconds = 60 if timeout_seconds and int(timeout_seconds) > 8 else 8
    out_names = names(list(outputs or []))
    with db.connect() as c:
        space = _space(c, cid)
    current = space["files"]
    if inputs is not None:
        in_names = names(list(inputs))
        missing_in = [n for n in in_names if n not in current]
        if missing_in:
            raise ValueError("Input files not found: " + ", ".join(missing_in))
        selected_in = {n: current[n] for n in in_names}
    else:
        selected_in = {}
        total_bytes = 0
        for n in sorted(current):
            if len(selected_in) >= COUNT:
                break
            raw = base64.b64decode(current[n])
            if total_bytes + len(raw) <= TOTAL:
                selected_in[n] = current[n]
                total_bytes += len(raw)
    proxy_env = _platform_gate(db, cid, {"python": "python", "js": "js", "sh": "shell"}[language],
                               f"agent: {language}")
    payload = dict(
        language=language,
        code=code,
        inputs=selected_in,
        outputs=out_names,
    )
    if timeout_seconds != 8:
        payload["timeout_seconds"] = timeout_seconds
    try:
        import env_vars

        with db.connect() as ec:
            user_env = env_vars.sandbox_env(ec)
        merged_env = dict(user_env)
        merged_env.update(proxy_env)
        if merged_env:
            payload["env"] = merged_env
    except ValueError:
        raise
    except Exception:
        user_env = {}
        if proxy_env:
            payload["env"] = proxy_env
    reply = _exchange(payload)
    rc, output, artifacts = _check_reply(reply, out_names)
    if user_env:
        for secret_val in user_env.values():
            if secret_val and len(secret_val) >= 6 and secret_val in output:
                output = output.replace(secret_val, "[redacted]")
    saved = []
    images = []
    if rc == 0 and sync and artifacts:
        with db.begin() as c:
            sp = _space(c, cid, True)
            merged = dict(sp["files"])
            merged.update(artifacts)
            checked_files(merged)
            _store(c, cid, sp["version"], merged)
        saved = sorted(artifacts.keys())
        for fname in saved:
            if os.path.splitext(fname)[1].lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                images.append(f"![{fname}](/api/lab/file/{cid}/{fname})")
    return {
        "exit_code": rc,
        "output": output[:6000],
        "duration_ms": reply.get("duration_ms"),
        "saved_files": saved,
        "images": images,
        "download_urls": {n: f"/api/lab/file/{cid}/{n}" for n in saved},
    }

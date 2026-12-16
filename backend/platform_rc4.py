"""RC4 platform layer: permission policy, runner internet/packages, long
tasks/services/terminal over a file IPC spool, health/backup/update info.

Design notes (coordinator integration):
- ``init(c)`` / ``install(app, db, owner)`` like the other modules; all
  routes are owner-only under ``/api/platform``.
- Public helpers accept either a SQLAlchemy Engine (``db``) or an open
  Connection, so callers inside a transaction can reuse theirs.
- No foreign keys to ``chats``: ``chat_id=''`` means "global" and the
  platform tables must survive chat deletion / standalone use.
- Default behaviour is RC3-compatible: no permission rules -> ``auto``,
  internet default ``off``.
- Sandbox protocol is file-based under ``RUNTIME_IPC`` (default
  ``/ipc-runtime``): ``cmd/<uuid>.json`` commands written by us,
  ``state/<task_id>.json`` + ``logs/<task_id>.log`` written by the sandbox.
  State files are read tolerantly (status/exit_code/restarts/started_at/
  finished_at/heartbeat, epoch or ISO timestamps).
- Egress policy file (``EGRESS_POLICY``, default ``/policy/policy.json``)
  is a JSON object mapping sha256(token) -> {mode, chat_id, exp(epoch)}.
  Only hashes are stored; the raw token goes to the task env as proxy
  password: ``http://agent:<token>@egress:8080``.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import bindparam, text
from sqlalchemy.engine import Connection

from spaces import query as q

TOOLS = ("shell", "python", "js", "internet", "mcp", "browser", "files", "long_tasks")
DECISIONS = ("auto", "approval", "deny")
SCOPES = ("once", "session", "chat", "always")
INTERNET_MODES = ("off", "packages", "approval", "full")
TASK_KINDS = ("long", "service", "terminal", "package")
RESTART_POLICIES = ("never", "on-failure", "always")
TASK_STATUSES = ("queued", "running", "exited", "failed", "stopped", "interrupted")
TERMINAL_STATUSES = ("exited", "failed", "stopped")
APPROVAL_TTL_MINUTES = 15
SESSION_GRANT_HOURS = 2
ONCE_GRANT_MINUTES = 15
LOG_LIMIT_BYTES = 64 * 1024
_STARTED = time.monotonic()


def init(c):
    for sql in (
        """CREATE TABLE IF NOT EXISTS permission_rules(
            id text PRIMARY KEY,
            chat_id text NOT NULL DEFAULT '',
            tool text NOT NULL CHECK (tool IN
                ('shell','python','js','internet','mcp','browser','files','long_tasks')),
            decision text NOT NULL CHECK (decision IN ('auto','approval','deny')),
            updated_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE(chat_id, tool))""",
        """CREATE TABLE IF NOT EXISTS permission_grants(
            id text PRIMARY KEY,
            chat_id text NOT NULL DEFAULT '',
            tool text NOT NULL,
            scope text NOT NULL CHECK (scope IN ('once','session','chat','always')),
            expires_at timestamptz,
            consumed_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now())""",
        "CREATE INDEX IF NOT EXISTS permission_grants_lookup "
        "ON permission_grants(tool, chat_id) WHERE consumed_at IS NULL",
        """CREATE TABLE IF NOT EXISTS approval_requests(
            id text PRIMARY KEY,
            chat_id text NOT NULL DEFAULT '',
            tool text NOT NULL,
            summary text NOT NULL DEFAULT '',
            state text NOT NULL DEFAULT 'pending'
                CHECK (state IN ('pending','approved','rejected','expired')),
            scope text CHECK (scope IN ('once','session','chat','always')),
            created_at timestamptz NOT NULL DEFAULT now(),
            expires_at timestamptz NOT NULL,
            decided_at timestamptz)""",
        "CREATE INDEX IF NOT EXISTS approval_requests_pending "
        "ON approval_requests(state, created_at DESC)",
        """CREATE TABLE IF NOT EXISTS permission_events(
            id bigserial PRIMARY KEY,
            chat_id text NOT NULL DEFAULT '',
            tool text NOT NULL,
            decision text NOT NULL,
            reason text NOT NULL DEFAULT '',
            created_at timestamptz NOT NULL DEFAULT now())""",
        "CREATE INDEX IF NOT EXISTS permission_events_recent "
        "ON permission_events(id DESC)",
        """CREATE TABLE IF NOT EXISTS runtime_settings(
            chat_id text PRIMARY KEY DEFAULT '',
            internet_mode text CHECK (internet_mode IN
                ('off','packages','approval','full')),
            updated_at timestamptz NOT NULL DEFAULT now())""",
        """CREATE TABLE IF NOT EXISTS runtime_tasks(
            id text PRIMARY KEY,
            chat_id text NOT NULL DEFAULT '',
            kind text NOT NULL CHECK (kind IN ('long','service','terminal','package')),
            name text NOT NULL DEFAULT '',
            command text NOT NULL,
            restart_policy text NOT NULL DEFAULT 'never'
                CHECK (restart_policy IN ('never','on-failure','always')),
            status text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','exited','failed','stopped','interrupted')),
            exit_code integer,
            restarts integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now(),
            started_at timestamptz,
            finished_at timestamptz)""",
        "CREATE INDEX IF NOT EXISTS runtime_tasks_chat "
        "ON runtime_tasks(chat_id, created_at DESC)",
        """CREATE TABLE IF NOT EXISTS backup_checks(
            id bigserial PRIMARY KEY,
            backup_id text,
            state text NOT NULL,
            detail text NOT NULL DEFAULT '',
            created_at timestamptz NOT NULL DEFAULT now())""",
        """CREATE TABLE IF NOT EXISTS platform_alerts(
            id bigserial PRIMARY KEY,
            component text NOT NULL DEFAULT 'health',
            ok boolean NOT NULL,
            detail text NOT NULL DEFAULT '',
            created_at timestamptz NOT NULL DEFAULT now())""",
    ):
        q(c, sql)


# --------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------


@contextmanager
def _tx(db):
    """Yield a connection in a transaction from an Engine or a Connection."""
    if isinstance(db, Connection):
        if db.in_transaction():
            with db.begin_nested():
                yield db
        else:
            with db.begin():
                yield db
    else:
        with db.begin() as c:
            yield c


@contextmanager
def _read(db):
    if isinstance(db, Connection):
        yield db
    else:
        with db.connect() as c:
            yield c


def _chat(chat_id) -> str:
    return "" if chat_id is None else str(chat_id)


def _validate_tool(tool):
    if tool not in TOOLS:
        raise ValueError(f"Unknown tool: {tool!r}")
    return tool


def _event(c, chat_id, tool, decision, reason=""):
    q(
        c,
        """INSERT INTO permission_events(chat_id,tool,decision,reason)
           VALUES(:chat,:tool,:decision,:reason)""",
        chat=_chat(chat_id),
        tool=tool,
        decision=decision,
        reason=str(reason or "")[:500],
    )


def _row_dict(row):
    return dict(row._mapping) if row is not None else None


def _clamp_limit(limit, default=100, maximum=500):
    try:
        value = int(limit)
    except (TypeError, ValueError):
        value = default
    return max(1, min(maximum, value))


# --------------------------------------------------------------------------
# 1) permission policy
# --------------------------------------------------------------------------


def _rule(c, chat_id, tool):
    """Effective rule decision: chat rule wins over global; default auto."""
    chat = _chat(chat_id)
    rows = q(
        c,
        """SELECT chat_id, decision FROM permission_rules
           WHERE tool=:tool AND chat_id IN ('', :chat)""",
        tool=tool,
        chat=chat,
    ).all()
    by_chat = {r.chat_id: r.decision for r in rows}
    if chat and chat in by_chat:
        return by_chat[chat], "chat"
    if "" in by_chat:
        return by_chat[""], "global"
    return "auto", "default"


def _active_grant(c, chat_id, tool, lock=False):
    """Best active grant: once first (most restrictive), then session/chat/always.

    A grant matches its own chat, or any chat when scope='always'.
    """
    sql = """SELECT * FROM permission_grants
             WHERE tool=:tool AND consumed_at IS NULL
               AND (expires_at IS NULL OR expires_at > clock_timestamp())
               AND (chat_id=:chat OR scope='always')
             ORDER BY CASE scope WHEN 'once' THEN 0 WHEN 'session' THEN 1
                                 WHEN 'chat' THEN 2 ELSE 3 END,
                      created_at
             LIMIT 1"""
    if lock:
        sql += " FOR UPDATE"
    return q(c, sql, tool=tool, chat=_chat(chat_id)).first()


def _evaluate(c, chat_id, tool):
    """(result, reason, grant_row) without side effects.

    result: 'allow' | 'deny' | 'approval'. Grant row is set when an
    approval-rule check is allowed by a grant (caller consumes 'once').
    """
    decision, source = _rule(c, chat_id, tool)
    if decision == "deny":
        return "deny", f"rule=deny ({source})", None
    if decision == "auto":
        return "allow", f"rule=auto ({source})", None
    grant = _active_grant(c, chat_id, tool, lock=True)
    if grant is not None:
        return "allow", f"grant scope={grant.scope}", grant
    return "approval", "rule=approval, no active grant", None


def _consume(c, grant):
    """Atomically consume a once-grant; returns False if already consumed."""
    if grant is None or grant.scope != "once":
        return True
    return bool(
        q(
            c,
            """UPDATE permission_grants SET consumed_at=clock_timestamp()
               WHERE id=:id AND consumed_at IS NULL RETURNING id""",
            id=grant.id,
        ).first()
    )


def _apply_check(c, chat_id, tool, summary=""):
    result, reason, grant = _evaluate(c, chat_id, tool)
    if result == "allow" and grant is not None and not _consume(c, grant):
        # Lost a race for the once-grant: re-evaluate once.
        result, reason, grant = _evaluate(c, chat_id, tool)
        if result == "allow" and grant is not None and not _consume(c, grant):
            result, reason = "approval", "once-grant already consumed"
    _event(c, chat_id, tool, result, reason + (f"; {summary}" if summary else ""))
    return result


def check(db, chat_id, tool, summary="") -> str:
    """'allow' | 'deny' | 'approval'. Logs every decision to the journal.

    A 'once' grant is consumed atomically on allow. 'session' grants live
    2h, 'chat'/'always' until revoked (DELETE /api/platform/grants/{id}).
    """
    _validate_tool(tool)
    with _tx(db) as c:
        return _apply_check(c, chat_id, tool, summary)


def _expire_approvals(c):
    q(
        c,
        """UPDATE approval_requests SET state='expired'
           WHERE state='pending' AND expires_at <= clock_timestamp()""",
    )


def _request_approval(c, chat_id, tool, summary):
    _expire_approvals(c)
    chat, summary = _chat(chat_id), str(summary or "")[:1000]
    # Serialize the dedup check for identical pending requests.
    q(
        c,
        "SELECT pg_advisory_xact_lock(hashtext(:key))",
        key=f"approval:{chat}:{tool}:{summary}",
    )
    existing = q(
        c,
        """SELECT id FROM approval_requests
           WHERE chat_id=:chat AND tool=:tool AND summary=:summary
             AND state='pending' AND expires_at > clock_timestamp()
           ORDER BY created_at LIMIT 1""",
        chat=chat,
        tool=tool,
        summary=summary,
    ).scalar()
    if existing:
        return existing
    aid = uuid4().hex
    now = q(c, "SELECT clock_timestamp()").scalar_one()
    q(
        c,
        """INSERT INTO approval_requests(id,chat_id,tool,summary,state,created_at,expires_at)
           VALUES(:id,:chat,:tool,:summary,'pending',:now,:expires)""",
        id=aid,
        chat=chat,
        tool=tool,
        summary=summary,
        now=now,
        expires=now + timedelta(minutes=APPROVAL_TTL_MINUTES),
    )
    return aid


def consume_grant(db, chat_id, tool) -> bool:
    """True if an active grant exists (once-grants are consumed atomically).
    Used where a grant is required regardless of the tool rule, e.g.
    internet_mode='approval'."""
    _validate_tool(tool)
    with _tx(db) as c:
        grant = _active_grant(c, chat_id, tool, lock=True)
        if grant is None:
            _event(c, chat_id, tool, "approval", "grant required, none active")
            return False
        if not _consume(c, grant):
            return False
        _event(c, chat_id, tool, "allow", f"grant scope={grant.scope}")
        return True


def request_approval(db, chat_id, tool, summary="") -> str:
    """Create (or reuse a pending identical) approval request; TTL 15 min."""
    _validate_tool(tool)
    with _tx(db) as c:
        return _request_approval(c, chat_id, tool, summary)


def _grant_expiry(scope, now):
    if scope == "once":
        return now + timedelta(minutes=ONCE_GRANT_MINUTES)
    if scope == "session":
        return now + timedelta(hours=SESSION_GRANT_HOURS)
    return None  # chat / always: until revoked


def _decide(c, approval_id, decision, scope):
    if decision not in ("approved", "rejected"):
        raise ValueError("decision must be 'approved' or 'rejected'")
    if scope not in SCOPES:
        raise ValueError(f"scope must be one of {SCOPES}")
    row = q(
        c,
        """UPDATE approval_requests
           SET state=:decision, scope=:scope, decided_at=clock_timestamp()
           WHERE id=:id AND state='pending' AND expires_at > clock_timestamp()
           RETURNING chat_id, tool""",
        id=approval_id,
        decision=decision,
        scope=scope,
    ).first()
    if row is None:
        existing = q(
            c,
            "SELECT state, expires_at FROM approval_requests WHERE id=:id",
            id=approval_id,
        ).first()
        if existing is None:
            raise LookupError("Approval request not found")
        if existing.state == "pending":
            q(
                c,
                "UPDATE approval_requests SET state='expired' WHERE id=:id",
                id=approval_id,
            )
            raise ValueError("The approval has expired")
        raise ValueError(f"A decision has already been made: {existing.state}")
    grant_id = None
    if decision == "approved":
        grant_id = uuid4().hex
        now = q(c, "SELECT clock_timestamp()").scalar_one()
        q(
            c,
            """INSERT INTO permission_grants(id,chat_id,tool,scope,expires_at,created_at)
               VALUES(:id,:chat,:tool,:scope,:expires,:now)""",
            id=grant_id,
            chat=row.chat_id,
            tool=row.tool,
            scope=scope,
            expires=_grant_expiry(scope, now),
            now=now,
        )
    _event(c, row.chat_id, row.tool, decision, f"approval {approval_id} scope={scope}")
    return {
        "id": approval_id,
        "state": decision,
        "scope": scope,
        "chat_id": row.chat_id,
        "tool": row.tool,
        "grant_id": grant_id,
    }


def decide(db, approval_id, decision, scope="once") -> dict:
    """Atomically decide a pending approval; approved creates a grant.

    Raises LookupError (unknown id) / ValueError (expired or already decided).
    """
    with _tx(db) as c:
        return _decide(c, approval_id, decision, scope)


# --------------------------------------------------------------------------
# 2) runner internet mode + egress tokens
# --------------------------------------------------------------------------


def _internet_modes(c, chat_id):
    chat = _chat(chat_id)
    rows = q(
        c,
        """SELECT chat_id, internet_mode FROM runtime_settings
           WHERE chat_id IN ('', :chat)""",
        chat=chat,
    ).all()
    by_chat = {r.chat_id: r.internet_mode for r in rows}
    global_mode = by_chat.get("") or "off"
    chat_mode = by_chat.get(chat) if chat else None
    effective = chat_mode or global_mode
    return global_mode, chat_mode, effective


def effective_internet_mode(db, chat_id) -> str:
    """Chat mode if set, else global, else 'off' (RC3 default)."""
    with _read(db) as c:
        return _internet_modes(c, chat_id)[2]


def _egress_policy_path() -> Path:
    return Path(os.getenv("EGRESS_POLICY", "/policy/policy.json"))


def _atomic_write_json(path: Path, payload: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, sort_keys=True)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)  # hashes only; egress may run as another uid
        os.replace(tmp, path)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def issue_egress_token(db, chat_id, mode, ttl=3600):
    """Issue a proxy token for mode 'packages'|'full'; None for off/approval.

    'approval' must be resolved by the caller (after a grant) into 'full'.
    The policy file stores only sha256(token) -> {mode, chat_id, exp};
    expired entries are pruned on every issue. ``db`` is accepted for
    signature symmetry and not used (policy is file-based for egress).
    """
    if mode in ("off", "approval"):
        return None
    if mode not in ("packages", "full"):
        raise ValueError(f"Unknown internet mode: {mode!r}")
    ttl = max(60, min(int(ttl or 3600), 7 * 24 * 3600))
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    path = _egress_policy_path()
    # Best-effort cross-process lock around read-modify-write.
    lock_fd = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        lock_fd = os.open(path.with_name(path.name + ".lock"), os.O_CREAT | os.O_RDWR, 0o644)
        try:
            import fcntl

            fcntl.flock(lock_fd, fcntl.LOCK_EX)
        except Exception:
            pass
        policy = {}
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                policy = loaded
        except (OSError, ValueError):
            policy = {}  # missing/corrupt policy: start clean, egress denies rest
        policy = {
            key: value
            for key, value in policy.items()
            if isinstance(value, dict) and int(value.get("exp") or 0) > now
        }
        policy[hashlib.sha256(token.encode()).hexdigest()] = {
            "mode": mode,
            "chat_id": _chat(chat_id),
            "exp": now + ttl,
        }
        _atomic_write_json(path, policy)
    finally:
        if lock_fd is not None:
            os.close(lock_fd)
    return token


def _proxy_env(token):
    host = os.getenv("EGRESS_HOST", "egress")
    port = os.getenv("EGRESS_PORT", "8080")
    url = f"http://agent:{token}@{host}:{port}"
    return {
        "http_proxy": url,
        "https_proxy": url,
        "HTTP_PROXY": url,
        "HTTPS_PROXY": url,
        "NO_PROXY": "localhost,127.0.0.1",
        "no_proxy": "localhost,127.0.0.1",
    }


# Public alias: coordinator/lab.py builds sandbox env via proxy_env(token).
proxy_env = _proxy_env


def _egress_log_entries(limit):
    path = Path(os.getenv("EGRESS_LOG", "/policy/egress.log"))
    if not path.is_file():
        return [], False
    try:
        size = path.stat().st_size
        with open(path, "rb") as f:
            if size > 256 * 1024:
                f.seek(size - 256 * 1024)
                f.readline()  # drop partial first line
            lines = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return [], False
    entries = []
    for line in lines[-limit:]:
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except ValueError:
            entries.append({"raw": line[:500]})
    return entries, True


# --------------------------------------------------------------------------
# 3) persistent packages in RUNNER_HOME
# --------------------------------------------------------------------------


def _runner_home() -> Path:
    return Path(os.getenv("RUNNER_HOME", "/home/agent"))


def _dir_size(root: Path, cap_entries=200_000):
    total, seen, truncated = 0, 0, False
    if not root.is_dir() or root.is_symlink():
        return 0, False
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [
            d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))
        ]
        for name in filenames:
            seen += 1
            if seen > cap_entries:
                return total, True
            try:
                total += os.lstat(os.path.join(dirpath, name)).st_size
            except OSError:
                pass
    return total, truncated


def _packages_info():
    home = _runner_home()
    pip = []
    for dist in sorted(home.glob(".local/lib/python*/site-packages/*.dist-info")):
        stem = dist.name[: -len(".dist-info")]
        name, _, version = stem.rpartition("-")
        pip.append({"name": name or stem, "version": version or None})
    npm = []
    modules = home / ".npm-global" / "lib" / "node_modules"
    if modules.is_dir() and not modules.is_symlink():
        candidates = []
        for entry in sorted(modules.iterdir()):
            if entry.name.startswith("@") and entry.is_dir() and not entry.is_symlink():
                candidates.extend(sorted(entry.iterdir()))
            elif not entry.name.startswith("."):
                candidates.append(entry)
        for entry in candidates:
            if entry.is_symlink() or not entry.is_dir():
                continue
            version = None
            try:
                meta = json.loads((entry / "package.json").read_text(encoding="utf-8"))
                version = meta.get("version")
            except (OSError, ValueError, AttributeError):
                pass
            rel = entry.relative_to(modules).as_posix()
            npm.append({"name": rel, "version": version})
    home_bytes, truncated = _dir_size(home)
    try:
        quota_mb = int(os.getenv("RUNNER_HOME_QUOTA_MB", "2048"))
    except ValueError:
        quota_mb = 2048
    quota_bytes = max(0, quota_mb) * 1024 * 1024
    return {
        "pip": pip,
        "npm": npm,
        "home": str(home),
        "home_bytes": home_bytes,
        "size_truncated": truncated,
        "quota_mb": quota_mb,
        "quota_bytes": quota_bytes,
        "usage_percent": round(100 * home_bytes / quota_bytes, 2) if quota_bytes else None,
        "over_quota": bool(quota_bytes and home_bytes > quota_bytes),
    }


_RESET_DIRS = (".local", ".npm-global", ".cache")


def _reset_packages():
    """Clear package dirs inside RUNNER_HOME; never follow symlinks out."""
    home = _runner_home()
    resolved_home = home.resolve()
    if str(resolved_home) == "/" or not str(resolved_home):
        raise HTTPException(500, "RUNNER_HOME is configured unsafely")
    removed, freed = [], 0
    for name in _RESET_DIRS:
        target = home / name
        if target.is_symlink() or (target.exists() and not target.is_dir()):
            # Remove the link/file itself; never touch its target.
            try:
                freed += target.lstat().st_size
            except OSError:
                pass
            target.unlink()
            removed.append(name)
            continue
        if not target.is_dir():
            continue
        # The resolved target must be exactly <home>/<name>.
        if target.resolve().parent != resolved_home or target.resolve().name != name:
            raise HTTPException(500, f"Unsafe package path: {name}")
        size, _ = _dir_size(target)
        freed += size
        shutil.rmtree(target)  # does not follow symlinks inside the tree
        removed.append(name)
    return {"ok": True, "removed": removed, "freed_bytes": freed}


_PIP_NAME = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?"
    r"((==|>=|<=|~=|!=|>|<)[A-Za-z0-9.*+!_-]+)?$"
)
_NPM_NAME = re.compile(
    r"^(@[a-z0-9-~][a-z0-9-._~]*/)?[a-z0-9-~][a-z0-9-._~]*"
    r"(@[A-Za-z0-9.*+_-]+)?$"
)


def _validate_packages(ecosystem, packages):
    pattern = _PIP_NAME if ecosystem == "pip" else _NPM_NAME
    cleaned = []
    for name in packages:
        name = str(name).strip()
        if not pattern.fullmatch(name):
            raise HTTPException(422, f"Invalid package name: {name!r}")
        cleaned.append(name)
    if not cleaned:
        raise HTTPException(422, "Specify at least one package")
    return cleaned


# --------------------------------------------------------------------------
# 4) long tasks / services / terminal (file IPC spool)
# --------------------------------------------------------------------------


def _ipc_root() -> Path:
    return Path(os.getenv("RUNTIME_IPC", "/ipc-runtime"))


def _write_cmd(payload: dict) -> Path:
    root = _ipc_root()
    cmd_dir = root / "cmd"
    for sub in ("cmd", "state", "logs"):
        (root / sub).mkdir(parents=True, exist_ok=True)
    name = uuid4().hex
    tmp = cmd_dir / f".{name}.tmp"
    final = cmd_dir / f"{name}.json"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o640)
    os.replace(tmp, final)
    return final


def _task_dict(row):
    data = _row_dict(row)
    return data


def _get_task(c, task_id):
    row = q(c, "SELECT * FROM runtime_tasks WHERE id=:id", id=task_id).first()
    if row is None:
        raise HTTPException(404, "Task not found")
    return row


def _parse_ts(value):
    """Epoch seconds or ISO string -> aware datetime, else None."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    return None


_STATE_ALIASES = {"done": "exited", "error": "failed", "killed": "stopped",
                  "dead": "failed", "success": "exited"}


def _read_state(task_id):
    path = _ipc_root() / "state" / f"{task_id}.json"
    try:
        if path.is_symlink() or not path.is_file():
            return None, None
        mtime = path.stat().st_mtime
        data = json.loads(path.read_text(encoding="utf-8"))
        return (data if isinstance(data, dict) else None), mtime
    except (OSError, ValueError):
        return None, None


def _notify_task(db, task, status):
    """Best-effort push via notify.deliver_event (fixed event word only)."""
    try:
        import notify

        if task.get("kind") == "service" and status == "failed":
            event = "service_down"
        elif status == "exited":
            event = "task_done"
        elif status == "failed":
            event = "task_failed"
        else:
            return
        notify.deliver_event(db, task["chat_id"], event)
    except Exception:
        return

def _sync_tasks(db, task_ids=None):
    """Fold sandbox state files into runtime_tasks; notify on completion.

    - running + no state file + started/created >60s ago -> interrupted
    - running in state + heartbeat field stale >60s -> interrupted
    - 'stopped' (user intent) is sticky vs a lagging 'running' state file
    - 'interrupted' revives if the sandbox later reports running/exited
    """
    transitions = []
    with _tx(db) as c:
        sql = "SELECT * FROM runtime_tasks WHERE status NOT IN ('exited','failed')"
        if task_ids:
            rows = c.execute(
                text(sql + " AND id IN :ids").bindparams(
                    bindparam("ids", expanding=True)
                ),
                {"ids": list(task_ids)},
            ).all()
        else:
            rows = q(c, sql).all()
        now = datetime.now(timezone.utc)
        for row in rows:
            state, _mtime = _read_state(row.id)
            updates = {}
            if state is None:
                if row.status == "running":
                    since = row.started_at or row.created_at
                    if since and (now - since).total_seconds() > 60:
                        updates["status"] = "interrupted"
            else:
                status = _STATE_ALIASES.get(
                    str(state.get("status") or ""), str(state.get("status") or "")
                )
                if status in TASK_STATUSES:
                    heartbeat = _parse_ts(
                        state.get("heartbeat", state.get("heartbeat_at"))
                    )
                    if (
                        status == "running"
                        and heartbeat is not None
                        and (now - heartbeat).total_seconds() > 60
                    ):
                        status = "interrupted"
                    if row.status == "stopped":
                        # User intent wins over a lagging sandbox state;
                        # exit_code/restarts below are still recorded.
                        status = "stopped"
                    if status != row.status:
                        updates["status"] = status
                if isinstance(state.get("exit_code"), int):
                    if state["exit_code"] != row.exit_code:
                        updates["exit_code"] = state["exit_code"]
                if isinstance(state.get("restarts"), int):
                    if state["restarts"] != row.restarts:
                        updates["restarts"] = state["restarts"]
                started = _parse_ts(state.get("started_at"))
                if started and row.started_at is None:
                    updates["started_at"] = started
                elif updates.get("status") == "running" and row.started_at is None:
                    updates["started_at"] = now
                finished = _parse_ts(state.get("finished_at"))
                new_status = updates.get("status", row.status)
                if new_status in TERMINAL_STATUSES and row.finished_at is None:
                    updates["finished_at"] = finished or now
            if not updates:
                continue
            assignments = ", ".join(f"{key}=:{key}" for key in updates)
            q(
                c,
                f"UPDATE runtime_tasks SET {assignments} WHERE id=:id",
                id=row.id,
                **updates,
            )
            new_status = updates.get("status")
            if new_status in ("exited", "failed") and row.status not in TERMINAL_STATUSES:
                task = _task_dict(row)
                task.update(updates)
                transitions.append((task, new_status))
    for task, status in transitions:
        _notify_task(db, task, status)
    # 24/7 services survive a sandbox restart: if the supervisor marked the
    # service failed/supervisor_restarted and the owner did not stop it,
    # re-issue its start command with a fresh egress token.
    try:
        with _tx(db) as c:
            rows = q(c, """SELECT * FROM runtime_tasks
                WHERE kind='service' AND status='failed'
                  AND restart_policy IN ('on-failure','always')""").all()
            revive = []
            for row in rows:
                state, _ = _read_state(row.id)
                if state and state.get("error") == "supervisor_restarted":
                    revive.append(row)
                    q(c, """UPDATE runtime_tasks SET status='queued',
                        finished_at=NULL WHERE id=:id""", id=row.id)
        for row in revive:
            env = {}
            mode = effective_internet_mode(db, row.chat_id)
            if mode in ("packages", "full"):
                token = issue_egress_token(db, row.chat_id, mode)
                if token:
                    env = _proxy_env(token)
            try:
                (_ipc_root() / "state" / f"{row.id}.json").unlink(missing_ok=True)
            except OSError:
                pass
            _write_cmd({"action": "start", "task_id": row.id,
                        "chat_id": row.chat_id, "kind": row.kind,
                        "name": row.name, "command": row.command,
                        "restart_policy": row.restart_policy, "env": env,
                        "cols": 80, "rows": 24, "data": None})
    except Exception:
        pass
    return transitions


def _create_task(db, chat_id, kind, name, command, restart_policy,
                 cols=80, rows=24, *, owner_initiated_package=False):
    """Insert a task + write its start command. Returns the task dict.

    Permission gate (long_tasks + shell) and internet-mode handling run in
    one transaction; approval/deny outcomes commit their journal/approval
    rows before raising HTTPException(409/403).
    """
    chat = _chat(chat_id)
    command = str(command or "").strip()
    if not command or len(command) > 8000 or "\x00" in command:
        raise HTTPException(422, "The command is empty or too long")
    if kind not in TASK_KINDS:
        raise HTTPException(422, f"Unknown task type: {kind!r}")
    if restart_policy not in RESTART_POLICIES:
        raise HTTPException(422, f"Unknown restart policy: {restart_policy!r}")
    name = (str(name or "").strip() or command[:60])[:120]
    task_id = uuid4().hex
    outcome = {}

    with _tx(db) as c:
        env = {}
        if owner_initiated_package:
            # Owner pressed "install": packages-only egress, no user env,
            # no permission gate (the click is the approval).
            token = issue_egress_token(db, chat, "packages")
            if token:
                env = _proxy_env(token)
        else:
            evaluations = {}
            for tool in ("long_tasks", "shell"):
                evaluations[tool] = _evaluate(c, chat, tool)
            denied = [t for t, (res, _, _) in evaluations.items() if res == "deny"]
            needs = [t for t, (res, _, _) in evaluations.items() if res == "approval"]
            if denied:
                tool = denied[0]
                _event(c, chat, tool, "deny", evaluations[tool][1] + f"; task: {name}")
                outcome["error"] = (403, f"Tool {tool} is denied by the permissions policy")
            elif needs:
                tool = needs[0]
                aid = _request_approval(c, chat, tool, f"{kind}: {command[:200]}")
                _event(c, chat, tool, "approval", f"task approval {aid}: {name}")
                outcome["error"] = (
                    409,
                    {"approval_id": aid, "tool": tool,
                     "detail": "Owner approval is required"},
                )
            else:
                for tool, (_res, reason, grant) in evaluations.items():
                    _consume(c, grant)
                    _event(c, chat, tool, "allow", reason + f"; task: {name}")
                # Internet env per effective mode.
                mode = _internet_modes(c, chat)[2]
                internet_rule, _src = _rule(c, chat, "internet")
                if mode == "off" or internet_rule == "deny":
                    env = {}
                elif mode in ("packages", "full"):
                    token = issue_egress_token(db, chat, mode)
                    env = _proxy_env(token) if token else {}
                elif mode == "approval":
                    grant = _active_grant(c, chat, "internet", lock=True)
                    if grant is not None:
                        _consume(c, grant)
                        _event(c, chat, "internet", "allow",
                               f"grant scope={grant.scope}; task: {name}")
                        token = issue_egress_token(db, chat, "full")
                        env = _proxy_env(token) if token else {}
                    else:
                        aid = _request_approval(
                            c, chat, "internet", f"internet for task: {command[:200]}"
                        )
                        _event(c, chat, "internet", "approval",
                               f"internet approval {aid}: {name}")
                        outcome["error"] = (
                            409,
                            {"approval_id": aid, "tool": "internet",
                             "detail": "Approval for internet access is required"},
                        )
        if "error" not in outcome:
            q(
                c,
                """INSERT INTO runtime_tasks
                   (id,chat_id,kind,name,command,restart_policy,status)
                   VALUES(:id,:chat,:kind,:name,:command,:restart,'queued')""",
                id=task_id,
                chat=chat,
                kind=kind,
                name=name,
                command=command,
                restart=restart_policy,
            )
            outcome["env"] = env
    if "error" in outcome:
        code, detail = outcome["error"]
        raise HTTPException(code, detail)
    try:
        _write_cmd(
            {
                "action": "start",
                "task_id": task_id,
                "chat_id": chat,
                "kind": kind,
                "name": name,
                "command": command,
                "restart_policy": restart_policy,
                "env": outcome["env"],
                "cols": cols,
                "rows": rows,
                "data": None,
            }
        )
    except OSError as exc:
        with _tx(db) as c:
            q(
                c,
                """UPDATE runtime_tasks SET status='failed', finished_at=now()
                   WHERE id=:id""",
                id=task_id,
            )
        raise HTTPException(
            503, {"task_id": task_id, "detail": f"Sandbox IPC is unavailable: {exc}"}
        )
    with _read(db) as c:
        return _task_dict(_get_task(c, task_id))


# --------------------------------------------------------------------------
# 5) health / backup verify / update info / alerts
# --------------------------------------------------------------------------


def _version():
    return os.getenv("APP_VERSION") or "2.0.0-rc.5-public"


def _health(db):
    components = {}

    try:
        with _read(db) as c:
            q(c, "SELECT 1").scalar_one()
        components["db"] = {"ok": True, "detail": "SELECT 1 ok"}
    except Exception as exc:  # never leak DSN/credentials
        components["db"] = {"ok": False, "detail": f"database error: {type(exc).__name__}"}

    redis_url = os.getenv("REDIS_URL")
    if not redis_url:
        components["redis"] = {"ok": False, "detail": "REDIS_URL is not set"}
    else:
        try:
            from redis import Redis

            with Redis.from_url(
                redis_url, socket_timeout=1, socket_connect_timeout=1
            ) as cache:
                pong = bool(cache.ping())
            components["redis"] = {
                "ok": pong,
                "detail": "PING ok" if pong else "PING did not respond",
            }
        except Exception as exc:
            components["redis"] = {
                "ok": False,
                "detail": f"redis is unavailable: {type(exc).__name__}",
            }

    try:
        usage = shutil.disk_usage("/")
        free_pct = 100 * usage.free / usage.total if usage.total else 0
        components["disk"] = {
            "ok": free_pct > 5 and usage.free > 1024**3,
            "detail": f"free {usage.free // (1024**3)} GB ({free_pct:.1f}%)",
            "total_bytes": usage.total,
            "free_bytes": usage.free,
            "free_percent": round(free_pct, 2),
        }
    except OSError as exc:
        components["disk"] = {"ok": False, "detail": f"disk_usage: {exc}"}

    spool = Path(os.getenv("RUNNER_SPOOL", "/ipc"))
    if spool.is_dir():
        try:
            files = [p for p in spool.iterdir() if p.is_file()]
            oldest_age = (
                int(time.time() - min(p.stat().st_mtime for p in files))
                if files
                else None
            )
        except OSError:
            files, oldest_age = [], None
        components["runner_spool"] = {
            "ok": True,
            "detail": f"{spool}: {len(files)} files",
            "path": str(spool),
            "files": len(files),
            "oldest_age_seconds": oldest_age,
        }
    else:
        components["runner_spool"] = {
            "ok": False,
            "detail": f"spool {spool} is missing",
            "path": str(spool),
            "files": 0,
            "oldest_age_seconds": None,
        }

    ipc = _ipc_root()
    state_dir = ipc / "state"
    fresh = 0
    if state_dir.is_dir():
        cutoff = time.time() - 120
        fresh = sum(
            1
            for p in state_dir.glob("*.json")
            if p.is_file() and p.stat().st_mtime >= cutoff
        )
    ipc_ok = ipc.is_dir() and os.access(ipc, os.W_OK)
    components["sandbox"] = {
        "ok": bool(fresh or ipc_ok),
        "detail": (
            f"fresh state files: {fresh}"
            if fresh
            else (f"IPC {ipc} is available" if ipc_ok else f"IPC {ipc} is unavailable")
        ),
        "path": str(ipc),
        "fresh_state_files": fresh,
    }

    policy_path = _egress_policy_path()
    if policy_path.is_file():
        try:
            loaded = json.loads(policy_path.read_text(encoding="utf-8"))
            count = len(loaded) if isinstance(loaded, dict) else -1
            components["egress_policy"] = {
                "ok": count >= 0,
                "detail": f"tokens in the policy: {count}" if count >= 0 else "the policy is corrupted",
                "path": str(policy_path),
                "tokens": max(count, 0),
            }
        except (OSError, ValueError):
            components["egress_policy"] = {
                "ok": False,
                "detail": "the policy file is unreadable/corrupted",
                "path": str(policy_path),
                "tokens": 0,
            }
    else:
        parent_ok = policy_path.parent.is_dir()
        components["egress_policy"] = {
            "ok": parent_ok,
            "detail": "the policy file has not been created yet (no tokens issued)"
            if parent_ok
            else f"the policy directory {policy_path.parent} is missing",
            "path": str(policy_path),
            "tokens": 0,
        }

    ok = all(component["ok"] for component in components.values())
    return {
        "ok": ok,
        "version": _version(),
        "uptime_seconds": int(time.monotonic() - _STARTED),
        "at": datetime.now(timezone.utc).isoformat(),
        "components": components,
    }


def _record_health_alert(db, health):
    """Insert a platform_alerts row only when overall health flips."""
    try:
        failed = [name for name, comp in health["components"].items() if not comp["ok"]]
        detail = "ok" if health["ok"] else "unavailable: " + ", ".join(failed)
        with _tx(db) as c:
            last = q(
                c,
                """SELECT ok FROM platform_alerts WHERE component='health'
                   ORDER BY id DESC LIMIT 1""",
            ).scalar()
            if last is None and health["ok"]:
                return
            if last is not None and bool(last) == health["ok"]:
                return
            q(
                c,
                """INSERT INTO platform_alerts(component,ok,detail)
                   VALUES('health',:ok,:detail)""",
                ok=health["ok"],
                detail=detail,
            )
    except Exception:
        pass  # health must answer even if the alert write fails (e.g. db down)


def _backup_verify(db, backup_id):
    """Honest verify of a backup_center snapshot: sha256 + JSON + format."""
    state, detail, found_id = "failed", "", backup_id
    try:
        with _read(db) as c:
            exists = q(c, "SELECT to_regclass('backup_snapshots')").scalar()
            if exists is None:
                state, detail = "failed", "the backup_snapshots table is missing"
            else:
                if backup_id:
                    row = q(
                        c,
                        """SELECT id,label,sha256,payload_json,size_bytes,created_at
                           FROM backup_snapshots WHERE id=:id""",
                        id=backup_id,
                    ).first()
                else:
                    row = q(
                        c,
                        """SELECT id,label,sha256,payload_json,size_bytes,created_at
                           FROM backup_snapshots ORDER BY created_at DESC LIMIT 1""",
                    ).first()
                if row is None:
                    state = "empty" if not backup_id else "failed"
                    detail = (
                        "there are no backups yet"
                        if not backup_id
                        else "snapshot not found"
                    )
                else:
                    found_id = row.id
                    raw = (row.payload_json or "").encode("utf-8")
                    digest = hashlib.sha256(raw).hexdigest()
                    if digest != row.sha256:
                        state, detail = "failed", "the snapshot sha256 does not match"
                    elif row.size_bytes and row.size_bytes != len(raw):
                        state, detail = "failed", "the snapshot size does not match"
                    else:
                        payload = json.loads(raw.decode("utf-8"))
                        if not isinstance(payload, dict) or not payload.get("format"):
                            state, detail = "failed", "unknown snapshot format"
                        else:
                            state = "ok"
                            detail = (
                                f"snapshot “{row.label}” is intact: sha256 and JSON are fine, "
                                f"format {payload.get('format')}"
                            )
    except Exception as exc:
        state, detail = "failed", f"verification failed: {type(exc).__name__}: {exc}"[:500]
    check_id = None
    try:
        with _tx(db) as c:
            check_id = q(
                c,
                """INSERT INTO backup_checks(backup_id,state,detail)
                   VALUES(:bid,:state,:detail) RETURNING id""",
                bid=found_id,
                state=state,
                detail=detail,
            ).scalar_one()
    except Exception:
        pass
    return {"id": check_id, "backup_id": found_id, "state": state, "detail": detail}


def _create_pre_update_backup(db):
    """Create a backup_center snapshot via its export function, lazily."""
    try:
        import backup_center

        categories = list(getattr(backup_center, "ALL_CATEGORIES", ()))
        export = getattr(backup_center, "_export_categories", None)
        if not categories or export is None:
            return {"ok": False, "detail": "backup_center does not provide export"}
        bid = uuid4().hex
        label = f"pre-update {_version()} {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC"
        with _tx(db) as c:
            exported = export(c, categories)
            raw = json.dumps(exported, ensure_ascii=False, indent=2)
            raw_bytes = raw.encode("utf-8")
            q(
                c,
                """INSERT INTO backup_snapshots
                   (id,label,categories,size_bytes,sha256,payload_json)
                   VALUES(:id,:label,CAST(:cats AS jsonb),:size,:sha,:payload)""",
                id=bid,
                label=label,
                cats=json.dumps(categories),
                size=len(raw_bytes),
                sha=hashlib.sha256(raw_bytes).hexdigest(),
                payload=raw,
            )
        return {"ok": True, "backup_id": bid, "label": label, "size_bytes": len(raw_bytes)}
    except Exception as exc:
        return {"ok": False, "detail": f"{type(exc).__name__}: {exc}"[:500]}


# --------------------------------------------------------------------------
# API
# --------------------------------------------------------------------------

ToolName = Literal["shell", "python", "js", "internet", "mcp", "browser", "files", "long_tasks"]
ScopeName = Literal["once", "session", "chat", "always"]
InternetMode = Literal["off", "packages", "approval", "full"]


class PermissionPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: Optional[str] = None  # null/'' = global
    tool: ToolName
    decision: Optional[Literal["auto", "approval", "deny"]] = None  # null = reset


class ApprovalDecide(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approved", "rejected"]
    scope: ScopeName = "once"


class InternetPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: Optional[str] = None  # null/'' = global
    mode: Optional[InternetMode] = None  # null = inherit (chat) / off (global)


class PackageInstall(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: str = ""
    ecosystem: Literal["pip", "npm"]
    packages: list[str] = Field(min_length=1, max_length=20)


class TaskCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: str = ""
    kind: Literal["long", "service", "terminal", "package"] = "long"
    name: Optional[str] = Field(None, max_length=120)
    command: str = Field(min_length=1, max_length=8000)
    restart_policy: Optional[Literal["never", "on-failure", "always"]] = None
    cols: int = Field(80, ge=1, le=500)
    rows: int = Field(24, ge=1, le=200)


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: str = Field(max_length=8192)


class TaskResize(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cols: int = Field(ge=1, le=500)
    rows: int = Field(ge=1, le=200)


class BackupVerify(BaseModel):
    model_config = ConfigDict(extra="forbid")
    backup_id: Optional[str] = None


def install(app, db, owner):
    api = APIRouter(prefix="/api/platform", dependencies=[Depends(owner)])

    # --- permissions ------------------------------------------------------
    @api.get("/permissions")
    def get_permissions(chat_id: Optional[str] = None):
        chat = _chat(chat_id)
        with _read(db) as c:
            rows = q(
                c,
                """SELECT chat_id,tool,decision,updated_at FROM permission_rules
                   WHERE chat_id IN ('', :chat)""",
                chat=chat,
            ).all()
            grants = q(
                c,
                """SELECT id,chat_id,tool,scope,expires_at,created_at
                   FROM permission_grants
                   WHERE consumed_at IS NULL
                     AND (expires_at IS NULL OR expires_at > clock_timestamp())
                     AND (chat_id=:chat OR scope='always')
                   ORDER BY created_at DESC LIMIT 100""",
                chat=chat,
            ).all()
        global_rules = {tool: None for tool in TOOLS}
        chat_rules = {tool: None for tool in TOOLS} if chat else None
        for row in rows:
            if row.chat_id == "":
                global_rules[row.tool] = row.decision
            elif chat_rules is not None:
                chat_rules[row.tool] = row.decision
        effective = {}
        for tool in TOOLS:
            if chat_rules and chat_rules[tool]:
                effective[tool] = chat_rules[tool]
            elif global_rules[tool]:
                effective[tool] = global_rules[tool]
            else:
                effective[tool] = "auto"
        return {
            "tools": list(TOOLS),
            "chat_id": chat or None,
            "global": global_rules,
            "chat": chat_rules,
            "effective": effective,
            "grants": [_row_dict(r) for r in grants],
        }

    @api.put("/permissions")
    def put_permission(body: PermissionPut):
        chat = _chat(body.chat_id)
        with _tx(db) as c:
            if body.decision is None:
                q(
                    c,
                    "DELETE FROM permission_rules WHERE chat_id=:chat AND tool=:tool",
                    chat=chat,
                    tool=body.tool,
                )
            else:
                q(
                    c,
                    """INSERT INTO permission_rules(id,chat_id,tool,decision,updated_at)
                       VALUES(:id,:chat,:tool,:decision,now())
                       ON CONFLICT(chat_id,tool) DO UPDATE
                       SET decision=excluded.decision, updated_at=now()""",
                    id=uuid4().hex,
                    chat=chat,
                    tool=body.tool,
                    decision=body.decision,
                )
        return get_permissions(chat or None)

    @api.delete("/grants/{grant_id}")
    def revoke_grant(grant_id: str):
        with _tx(db) as c:
            deleted = q(
                c, "DELETE FROM permission_grants WHERE id=:id", id=grant_id
            ).rowcount
        if not deleted:
            raise HTTPException(404, "Grant not found")
        return {"ok": True}

    @api.get("/approvals")
    def list_approvals(state: str = "pending", limit: int = 100):
        if state not in ("pending", "approved", "rejected", "expired", "all"):
            raise HTTPException(422, "Unknown state")
        with _tx(db) as c:
            _expire_approvals(c)
            sql = """SELECT id,chat_id,tool,summary,state,scope,
                            created_at,expires_at,decided_at
                     FROM approval_requests"""
            params = {"limit": _clamp_limit(limit)}
            if state != "all":
                sql += " WHERE state=:state"
                params["state"] = state
            sql += " ORDER BY created_at DESC LIMIT :limit"
            rows = q(c, sql, **params).all()
        return {"approvals": [_row_dict(r) for r in rows]}

    @api.post("/approvals/{approval_id}/decide")
    def decide_approval(approval_id: str, body: ApprovalDecide):
        try:
            return decide(db, approval_id, body.decision, body.scope)
        except LookupError:
            raise HTTPException(404, "Approval request not found")
        except ValueError as exc:
            raise HTTPException(409, str(exc))

    @api.get("/journal")
    def journal(limit: int = 100, chat_id: Optional[str] = None):
        with _read(db) as c:
            sql = """SELECT id,chat_id,tool,decision,reason,created_at
                     FROM permission_events"""
            params = {"limit": _clamp_limit(limit)}
            if chat_id:
                sql += " WHERE chat_id=:chat"
                params["chat"] = chat_id
            sql += " ORDER BY id DESC LIMIT :limit"
            rows = q(c, sql, **params).all()
        return {"events": [_row_dict(r) for r in rows]}

    # --- internet ---------------------------------------------------------
    @api.get("/internet")
    def get_internet(chat_id: Optional[str] = None):
        with _read(db) as c:
            global_mode, chat_mode, effective = _internet_modes(c, chat_id)
        return {
            "chat_id": _chat(chat_id) or None,
            "modes": list(INTERNET_MODES),
            "global_mode": global_mode,
            "chat_mode": chat_mode,
            "effective_mode": effective,
        }

    @api.put("/internet")
    def put_internet(body: InternetPut):
        chat = _chat(body.chat_id)
        with _tx(db) as c:
            if body.mode is None:
                q(c, "DELETE FROM runtime_settings WHERE chat_id=:chat", chat=chat)
            else:
                q(
                    c,
                    """INSERT INTO runtime_settings(chat_id,internet_mode,updated_at)
                       VALUES(:chat,:mode,now())
                       ON CONFLICT(chat_id) DO UPDATE
                       SET internet_mode=excluded.internet_mode, updated_at=now()""",
                    chat=chat,
                    mode=body.mode,
                )
        return get_internet(chat or None)

    @api.get("/egress-log")
    def egress_log(limit: int = 100):
        entries, exists = _egress_log_entries(_clamp_limit(limit))
        return {"entries": entries, "exists": exists}

    # --- packages ---------------------------------------------------------
    @api.get("/packages")
    def get_packages():
        return _packages_info()

    @api.post("/packages/reset")
    def reset_packages():
        result = _reset_packages()
        result["packages"] = _packages_info()
        return result

    @api.post("/packages/install", status_code=201)
    def install_packages(body: PackageInstall):
        import shlex

        packages = _validate_packages(body.ecosystem, body.packages)
        quoted = " ".join(shlex.quote(p) for p in packages)
        if body.ecosystem == "pip":
            command = f"pip install --user {quoted}"
        else:
            command = f"npm install -g {quoted}"
        task = _create_task(
            db,
            body.chat_id,
            "package",
            f"{body.ecosystem} install: {', '.join(packages)}"[:120],
            command,
            "never",
            owner_initiated_package=True,
        )
        return {"task": task}

    # --- tasks ------------------------------------------------------------
    @api.post("/tasks", status_code=201)
    def create_task(body: TaskCreate):
        restart = body.restart_policy or (
            "on-failure" if body.kind == "service" else "never"
        )
        task = _create_task(
            db, body.chat_id, body.kind, body.name, body.command,
            restart, cols=body.cols, rows=body.rows,
        )
        return {"task": task}

    @api.get("/tasks")
    def list_tasks(chat_id: Optional[str] = None, limit: int = 100):
        _sync_tasks(db)
        with _read(db) as c:
            sql = "SELECT * FROM runtime_tasks"
            params = {"limit": _clamp_limit(limit)}
            if chat_id:
                sql += " WHERE chat_id=:chat"
                params["chat"] = chat_id
            sql += " ORDER BY created_at DESC LIMIT :limit"
            rows = q(c, sql, **params).all()
        return {"tasks": [_task_dict(r) for r in rows]}

    @api.get("/tasks/{task_id}")
    def get_task(task_id: str):
        _sync_tasks(db, [task_id])
        with _read(db) as c:
            return {"task": _task_dict(_get_task(c, task_id))}

    @api.get("/tasks/{task_id}/log")
    def task_log(task_id: str, offset: Optional[int] = Query(None, ge=0)):
        _sync_tasks(db, [task_id])
        with _read(db) as c:
            _get_task(c, task_id)
        path = _ipc_root() / "logs" / f"{task_id}.log"
        data, size, start = b"", 0, 0
        if path.is_file() and not path.is_symlink():
            size = path.stat().st_size
            start = max(0, size - LOG_LIMIT_BYTES) if offset is None else offset
            if start > size:  # log rotated/truncated: restart from 0
                start = 0
            with open(path, "rb") as f:
                f.seek(start)
                data = f.read(LOG_LIMIT_BYTES)
        text = data.decode("utf-8", "replace")
        return {
            "task_id": task_id,
            "offset": start,
            "next_offset": start + len(data),
            "size": size,
            "truncated": bool(offset is None and start > 0),
            "data": text,
            "text": text,
        }

    def _task_action(task_id, action, extra=None):
        _sync_tasks(db, [task_id])
        with _tx(db) as c:
            row = _get_task(c, task_id)
            if action in ("input", "resize") and row.status in TERMINAL_STATUSES:
                raise HTTPException(409, "The task has already finished")
            task = _task_dict(row)
            if action in ("cancel", "stop") and row.status not in TERMINAL_STATUSES:
                q(
                    c,
                    """UPDATE runtime_tasks
                       SET status='stopped', finished_at=now() WHERE id=:id""",
                    id=task_id,
                )
                task["status"] = "stopped"
        payload = {
            "action": action,
            "task_id": task_id,
            "chat_id": task["chat_id"],
            "kind": task["kind"],
            "command": task["command"],
            "restart_policy": task["restart_policy"],
            "env": {},
            "cols": 80,
            "rows": 24,
            "data": None,
        }
        if extra:
            payload.update(extra)
        try:
            _write_cmd(payload)
        except OSError as exc:
            raise HTTPException(503, f"Sandbox IPC is unavailable: {exc}")
        return {"ok": True, "task": task}

    @api.post("/tasks/{task_id}/cancel")
    def cancel_task(task_id: str):
        return _task_action(task_id, "cancel")

    @api.post("/tasks/{task_id}/stop")
    def stop_task(task_id: str):
        return _task_action(task_id, "stop")

    @api.post("/tasks/{task_id}/retry", status_code=201)
    def retry_task(task_id: str):
        with _read(db) as c:
            row = _get_task(c, task_id)
        task = _create_task(
            db, row.chat_id, row.kind, row.name, row.command, row.restart_policy
        )
        return {"task": task}

    @api.post("/tasks/{task_id}/input")
    def task_input(task_id: str, body: TaskInput):
        return _task_action(task_id, "input", {"data": body.data})

    @api.post("/tasks/{task_id}/resize")
    def task_resize(task_id: str, body: TaskResize):
        return _task_action(
            task_id, "resize", {"cols": body.cols, "rows": body.rows}
        )

    # --- health / backup / update -----------------------------------------
    @api.get("/health")
    def health():
        result = _health(db)
        _record_health_alert(db, result)
        return result

    @api.get("/alerts")
    def alerts(limit: int = 50):
        with _read(db) as c:
            rows = q(
                c,
                """SELECT id,component,ok,detail,created_at FROM platform_alerts
                   ORDER BY id DESC LIMIT :limit""",
                limit=_clamp_limit(limit),
            ).all()
        return {"alerts": [_row_dict(r) for r in rows]}

    @api.post("/backup-verify")
    def backup_verify(body: Optional[BackupVerify] = None):
        return _backup_verify(db, body.backup_id if body else None)

    @api.get("/backup-verify")
    @api.get("/backup-checks")
    def backup_checks(limit: int = 50):
        with _read(db) as c:
            rows = q(
                c,
                """SELECT id,backup_id,state,detail,created_at FROM backup_checks
                   ORDER BY id DESC LIMIT :limit""",
                limit=_clamp_limit(limit),
            ).all()
        return {"checks": [_row_dict(r) for r in rows]}

    @api.get("/update-info")
    def update_info():
        return {
            "version": _version(),
            "update_instructions": (
                "1) Click “Prepare update” (POST /api/platform/pre-update): "
                "a backup snapshot and a health snapshot will be created. "
                "2) Stop the stack (./cloud.sh down) and keep a copy of the data directory. "
                "3) Extract the new archive over it and run ./cloud.sh up. "
                "4) Check GET /api/platform/health and the permissions log."
            ),
            "rollback_instructions": (
                "Rollback: stop the stack, restore the previous archive/image, "
                "run ./cloud.sh up; if needed, restore the "
                "pre-update snapshot via the Backup Center (Settings → Backups). "
                "The RC4 tables are additive and do not interfere with the previous version."
            ),
            "pre_update_endpoint": "/api/platform/pre-update",
        }

    @api.post("/pre-update")
    def pre_update():
        backup = _create_pre_update_backup(db)
        health_snapshot = _health(db)
        _record_health_alert(db, health_snapshot)
        return {
            "ok": bool(backup.get("ok")),
            "version": _version(),
            "backup": backup,
            "health": health_snapshot,
            "health_ok": health_snapshot["ok"],
        }

    app.include_router(api)

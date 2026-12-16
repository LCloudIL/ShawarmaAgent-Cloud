"""Owner-only diagnostics. No external service calls except PostgreSQL and Redis."""

from __future__ import annotations

import os
import re
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock

from fastapi import Depends
from redis import Redis
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

import extras
import pilot
import subscriptions

_SECRET_PATTERNS = re.compile(
    r"(sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|AIza[0-9A-Za-z_-]{10,}|Bearer\s+[a-zA-Z0-9._-]{10,})"
)


def _redact(value: str) -> str:
    return _SECRET_PATTERNS.sub("[REDACTED]", str(value or ""))[:500]


def init(c):
    # Stamp the existing UPDATE itself, including cancellation and watchdog failures.
    # No history backfill: legacy and imported jobs have no known completion time.
    for sql in (
        """CREATE TABLE IF NOT EXISTS monitor_worker (
             singleton boolean PRIMARY KEY CHECK(singleton), seen timestamptz NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS monitor_events (
             id bigserial PRIMARY KEY,
             category text NOT NULL,
             message text NOT NULL,
             detail text NOT NULL DEFAULT '',
             created_at timestamptz NOT NULL DEFAULT now())""",
        "CREATE INDEX IF NOT EXISTS monitor_events_recent ON monitor_events(created_at DESC, id DESC)",
        "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finished_at timestamptz",
        """CREATE OR REPLACE FUNCTION monitor_finish() RETURNS trigger
           LANGUAGE plpgsql AS $$
           BEGIN
             IF NEW.status IN ('done','failed','cancelled') THEN
               NEW.finished_at := statement_timestamp();
             ELSE
               NEW.finished_at := NULL;
             END IF;
             RETURN NEW;
           END; $$""",
        """CREATE OR REPLACE TRIGGER monitor_finish BEFORE UPDATE OF status ON jobs
           FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
           EXECUTE FUNCTION monitor_finish()""",
        "CREATE INDEX IF NOT EXISTS monitor_recent ON jobs(created_at DESC, seq DESC) WHERE status IN ('failed','done','cancelled')",
        "CREATE INDEX IF NOT EXISTS monitor_failed ON jobs(created_at DESC, seq DESC) WHERE status='failed'",
    ):
        c.execute(text(sql))


def record_event(c, category: str, message: str, detail: str = ""):
    try:
        with c.begin_nested():
            c.execute(
                text(
                    "INSERT INTO monitor_events(category,message,detail) VALUES(:cat,:msg,:det)"
                ),
                {"cat": category[:40], "msg": _redact(message), "det": _redact(detail)},
            )
            c.execute(
                text(
                    "DELETE FROM monitor_events WHERE id NOT IN (SELECT id FROM monitor_events ORDER BY id DESC LIMIT 200)"
                )
            )
    except SQLAlchemyError:
        pass


def warnings() -> list[str]:
    notes: list[str] = []
    if Path("/pilot").is_dir() and os.getenv("ENABLE_BROWSER") != "1":
        notes.append(
            "The browser profile is connected (/pilot is mounted), but the ENABLE_BROWSER flag is missing — restart the stack via ./cloud.sh up"
        )
    if Path("/ipc").is_dir() and os.getenv("ENABLE_COMPUTE") != "1":
        notes.append(
            "The compute profile is connected (/ipc is mounted), but the ENABLE_COMPUTE flag is missing — restart the stack via ./cloud.sh up"
        )
    return notes


def pulse(c):
    """Called inside the short dispatch/claim transaction, never by the panel."""
    try:
        with c.begin_nested():
            # Don't serialize a claim behind a dispatcher holding the singleton row.
            c.execute(
                text(
                    """INSERT INTO monitor_worker(singleton,seen)
                       SELECT true, clock_timestamp() WHERE pg_try_advisory_xact_lock(379121, 7)
                       ON CONFLICT(singleton) DO UPDATE SET seen=EXCLUDED.seen"""
                )
            )
    except SQLAlchemyError:
        # A missing migration on rolling restart must not prevent job execution.
        pass


def _services():
    def present(*names):
        return all(os.getenv(n, "").strip() for n in names)

    provider = os.getenv("AI_PROVIDER", "ui").strip().lower()
    model = (
        True
        if provider == "ui"
        else (
            subscriptions.enabled(provider)
            if provider in subscriptions.NAMES
            else (
                present("MUSE_API_KEY")
                if provider == "muse"
                else provider in ("openai", "anthropic", "gemini")
                and present("AI_API_KEY")
            )
        )
    )
    try:
        sources = bool(extras.sources())
    except ValueError:
        sources = False
    # Only configuration, as seen by this API. Never publish environment values.
    return {
        "model": model,
        "chatgpt": subscriptions.enabled("chatgpt"),
        "copilot": subscriptions.enabled("copilot"),
        "browser": pilot.enabled(),
        "compute": os.getenv("ENABLE_COMPUTE") == "1",
        "sources": sources,
        "mcp": present("MCP_ENDPOINT", "MCP_READ_TOOLS"),
        "embeddings": present("MEMORY_EMBEDDING_KEY"),
        "push": present("VAPID_PRIVATE_KEY", "VAPID_SUBJECT"),
        "telegram": present("TELEGRAM_CHAT_ID", "TELEGRAM_BOT_TOKEN"),
    }


def _redis():
    url = os.getenv("REDIS_URL")
    if not url:
        return None
    try:
        with Redis.from_url(url, socket_timeout=1, socket_connect_timeout=1) as cache:
            return bool(cache.ping())
    except Exception:
        return False


_cpu_lock = Lock()
_sample = None


def _runtime():
    global _sample
    cpu = rss = disk = None
    # A process-local baseline, not host utilization. Ignore sub-second polls.
    with _cpu_lock:
        now, used = time.monotonic(), time.process_time()
        if _sample is None or _sample[0] != os.getpid():
            _sample = os.getpid(), now, used, None
        _, since, baseline, cpu = _sample
        if now - since >= 1:
            cpu = dict(
                percent=round(100 * (used - baseline) / (now - since), 2),
                seconds=round(now - since),
            )
            _sample = os.getpid(), now, used, cpu
    try:
        rss = int(Path("/proc/self/statm").read_text().split()[1]) * os.sysconf(
            "SC_PAGE_SIZE"
        )
    except (OSError, IndexError, ValueError, AttributeError):
        pass
    try:
        usage = shutil.disk_usage("/")
        disk = dict(total=usage.total, free=usage.free, used=usage.used)
    except OSError:
        pass
    return dict(cpu=cpu, rss=rss, disk=disk)


def _jobs(c):
    counts = (
        c.execute(
            text(
                """
        SELECT count(*) FILTER(WHERE status='queued') AS queued,
               count(*) FILTER(WHERE status='running') AS running,
               count(*) FILTER(WHERE status='failed') AS failed,
               count(*) FILTER(WHERE status='done') AS done,
               count(*) FILTER(WHERE status='cancelled') AS cancelled FROM jobs
        """
            )
        )
        .mappings()
        .one()
    )
    groups = dict(counts=dict(counts))
    # The SQL fragments are constants. Even the prompt prefix is never returned.
    for group, clause in (
        (
            "active",
            "status IN ('queued','running') ORDER BY (status='running') DESC, seq",
        ),
        (
            "recent",
            "status IN ('failed','done','cancelled') ORDER BY created_at DESC, seq DESC",
        ),
        ("failed", "status='failed' ORDER BY created_at DESC, seq DESC"),
    ):
        rows = c.execute(
            text(
                """
            SELECT seq, status, created_at, started, finished_at,
              CASE split_part(translate(left(prompt,12),chr(10)||chr(9)||chr(13),'   '),' ',1)
                WHEN '/python' THEN 'Python' WHEN '/js' THEN 'JavaScript'
                WHEN '/mission' THEN 'Mission' WHEN '/swarm' THEN 'Sub-agents' WHEN '/inbox' THEN 'Autopilot' WHEN '/sh' THEN 'Shell' WHEN '/read' THEN 'Reading'
                WHEN '/tools' THEN 'Tools' WHEN '/mcp' THEN 'MCP'
                WHEN '/browse' THEN 'Browser' WHEN '/remote' THEN 'Browser'
                WHEN '/guide' THEN 'Browser' ELSE 'Dialog' END AS kind,
              extract(epoch FROM CASE status
                 WHEN 'queued' THEN now()-created_at
                 WHEN 'running' THEN now()-started
                 ELSE finished_at-started END)::double precision AS seconds
            FROM jobs WHERE """
                + clause
                + " LIMIT 20"
            )
        ).mappings()
        groups[group] = [dict(r) for r in rows]
    return groups


def _database(db):
    result = dict(database=False, jobs=None, storage=None, worker=None, events=[])
    try:
        with db.connect() as c:
            c.execute(
                text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            )
            c.execute(text("SET LOCAL statement_timeout='2s'"))
            c.execute(text("SELECT 1")).one()
            result["database"] = True
            # Keep independent metrics available even on a partial schema or missing grant.
            for key, read in (
                (
                    "worker",
                    lambda: c.execute(
                        text(
                            """
                    SELECT seen, extract(epoch FROM now()-seen)::double precision AS age
                    FROM monitor_worker WHERE singleton"""
                        )
                    )
                    .mappings()
                    .first(),
                ),
                ("jobs", lambda: _jobs(c)),
                (
                    "events",
                    lambda: [
                        dict(r)
                        for r in c.execute(
                            text(
                                "SELECT id,category,message,detail,created_at FROM monitor_events ORDER BY id DESC LIMIT 30"
                            )
                        ).mappings()
                    ],
                ),
                (
                    "storage",
                    lambda: c.execute(
                        text(
                            """
                    SELECT pg_database_size(current_database()) AS total,
                        pg_total_relation_size(to_regclass('jobs')) AS jobs,
                        pg_total_relation_size(to_regclass('space_files')) AS files,
                        pg_total_relation_size(to_regclass('pilot_photos')) AS photos
                    """
                        )
                    )
                    .mappings()
                    .one(),
                ),
            ):
                try:
                    with c.begin_nested():
                        data = read()
                        if data is not None:
                            result[key] = data if isinstance(data, list) else dict(data)
                except SQLAlchemyError:
                    pass
    except SQLAlchemyError:
        pass
    return result


def install(app, db, owner):
    @app.get("/api/monitor")
    def snapshot(auth=Depends(owner)):
        return dict(
            **_database(db),
            redis=_redis(),
            services=_services(),
            warnings=warnings(),
            runtime=_runtime(),
            at=datetime.now(timezone.utc)
        )

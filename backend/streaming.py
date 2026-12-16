"""Live tool execution telemetry, Thinking persistence, and ToolLoopDetector."""

from __future__ import annotations

import hashlib
import json
import time
from typing import Optional

from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    _q(c, "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS thinking text DEFAULT ''")
    _q(
        c,
        "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS tool_events jsonb NOT NULL DEFAULT '[]'",
    )
    _q(
        c,
        "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT '{}'",
    )


class ToolLoopDetector:
    """Detects stuck agent tool calls: identical repeats or alternating A-B-A-B ping-pong."""

    def __init__(self, max_same: int = 3, max_pingpong: int = 2):
        self.max_same = max_same
        self.max_pingpong = max_pingpong
        self._history: list[tuple[str, str]] = []
        self._counts: dict[tuple[str, str], int] = {}

    def _sig(self, name: str, args) -> tuple[str, str]:
        try:
            canon = json.dumps(args, sort_keys=True, ensure_ascii=False)
        except Exception:
            canon = str(args)
        digest = hashlib.sha256(canon.encode("utf-8", errors="ignore")).hexdigest()[:16]
        return (str(name), digest)

    def record(self, name: str, args) -> tuple[bool, str]:
        sig = self._sig(name, args)
        self._history.append(sig)
        self._counts[sig] = self._counts.get(sig, 0) + 1
        if self._counts[sig] >= self.max_same:
            return (
                True,
                f"Обнаружен цикл: инструмент «{name}» вызван {self._counts[sig]} раза подряд с теми же аргументами.",
            )
        # Detect A -> B -> A -> B alternating loop
        if len(self._history) >= 4:
            a, b, c, d = self._history[-4:]
            if a == c and b == d and a != b:
                return (
                    True,
                    f"Обнаружен цикл чередования инструментов «{a[0]}» ↔ «{b[0]}».",
                )
        return False, ""


def set_thinking(db, job_id: str, thinking_text: str):
    if not thinking_text:
        return
    clean = thinking_text.replace("\x00", "")[:50000]
    with db.begin() as c:
        _q(
            c,
            "UPDATE jobs SET thinking=:t WHERE id=:i",
            t=clean,
            i=job_id,
        )


def merge_meta(db, job_id: str, patch: dict):
    if not patch:
        return
    with db.begin() as c:
        row = _q(c, "SELECT meta FROM jobs WHERE id=:i", i=job_id).first()
        current = {}
        if row and row.meta:
            current = row.meta if isinstance(row.meta, dict) else json.loads(row.meta)
        current.update(patch)
        _q(
            c,
            "UPDATE jobs SET meta=:m WHERE id=:i",
            m=json.dumps(current, ensure_ascii=False),
            i=job_id,
        )


def push_tool_event(
    db,
    job_id: str,
    step: int,
    name: str,
    status: str,
    *,
    preview: str = "",
    ok: Optional[bool] = None,
    duration_ms: Optional[int] = None,
):
    now = int(time.time() * 1000)
    try:
        with db.begin() as c:
            row = _q(
                c, "SELECT tool_events FROM jobs WHERE id=:i FOR UPDATE", i=job_id
            ).first()
            if not row:
                return
            events = (
                list(row.tool_events)
                if isinstance(row.tool_events, list)
                else json.loads(row.tool_events or "[]")
            )
            existing = next((e for e in events if e.get("step") == step), None)
            if existing:
                existing["status"] = status
                if preview:
                    existing["preview"] = preview[:400]
                if ok is not None:
                    existing["ok"] = ok
                if duration_ms is not None:
                    existing["duration_ms"] = duration_ms
                existing["finished_at"] = now
            else:
                events.append(
                    {
                        "step": step,
                        "name": name,
                        "status": status,
                        "preview": preview[:400],
                        "ok": ok,
                        "started_at": now,
                        "duration_ms": duration_ms,
                    }
                )
            _q(
                c,
                "UPDATE jobs SET tool_events=:ev WHERE id=:i",
                ev=json.dumps(events[-40:], ensure_ascii=False),
                i=job_id,
            )
    except Exception:
        pass


def install(app, db, owner):
    # Columns are surfaced via /api/live/{jid} and /api/chats/{cid}.
    pass

"""Owner live CDP streaming & takeover control of automated pages (with keyboard, POST, sessions)."""

import asyncio
import json
from typing import Literal, Optional
from fastapi import Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from pilot import MISSION_BROWSER_PREFIX, Step, Flow
from extras import JobError


def q(c, s, **kw):
    return c.execute(text(s), kw)


def init(c):
    q(
        c,
        """CREATE TABLE IF NOT EXISTS pilot_watch(job_id text primary key references jobs(id) on delete cascade,
    pause boolean not null default false, frame jsonb, command jsonb, ended boolean not null default false)""",
    )
    q(c, "ALTER TABLE pilot_watch ADD COLUMN IF NOT EXISTS live_frame jsonb")


class Command(BaseModel):
    mode: Literal["pause", "resume", "manual", "stop"]
    step: Optional[int] = Field(None, ge=0, le=400)
    next: Optional[Step] = None


_MANUAL_ACTIONS = (
    "click",
    "point",
    "fill",
    "type",
    "key",
    "goto",
    "scroll",
    "tab",
    "back",
    "select",
    "newtab",
    "extend",
    "save_session",
)


def _read_watch(c, jid: str):
    row = (
        q(
            c,
            """SELECT j.id,j.chat_id,j.status,j.phase,w.pause,w.ended,w.command IS NOT NULL AS waiting,
            CASE WHEN j.status='running' THEN w.frame END AS frame,
            CASE WHEN j.status='running' THEN w.live_frame END AS live_frame,
            r.name,r.log,r.images,r.error
            FROM jobs j LEFT JOIN pilot_watch w ON w.job_id=j.id LEFT JOIN pilot_runs r ON j.id=r.job_id
            WHERE j.id=:i AND (j.prompt LIKE '/browse %' OR j.prompt LIKE '/guide %'
                OR (j.prompt LIKE :mission AND w.job_id IS NOT NULL))""",
            i=jid,
            mission=MISSION_BROWSER_PREFIX + "%",
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def install(app, db, owner):
    @app.get("/api/watch/{jid}")
    def read(jid: str, auth=Depends(owner)):
        with db.connect() as c:
            run = _read_watch(c, jid)
            if not run:
                raise HTTPException(404, "No such browser run")
            return run

    @app.get("/api/watch/{jid}/stream")
    async def stream(jid: str, auth=Depends(owner)):
        def load():
            with db.connect() as c:
                return _read_watch(c, jid)

        async def events():
            last_sig = None
            for n in range(6000):
                row = await asyncio.to_thread(load)
                if not row:
                    return
                sig = (
                    row["status"],
                    row["phase"],
                    row["pause"],
                    row["ended"],
                    row["waiting"],
                    (row.get("frame") or {}).get("step"),
                    (row.get("live_frame") or {}).get("ts"),
                    len(row.get("log") or []),
                )
                if sig != last_sig:
                    yield "data: " + json.dumps(row, ensure_ascii=False) + "\n\n"
                    last_sig = sig
                elif n % 40 == 0:
                    yield ": ping\n\n"
                if row["ended"] or row["status"] not in ("running", "queued"):
                    return
                await asyncio.sleep(0.15)

        return StreamingResponse(
            events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"}
        )

    @app.post("/api/watch/{jid}")
    def control(jid: str, data: Command, auth=Depends(owner)):
        with db.begin() as c:
            job = q(
                c,
                "SELECT status,prompt FROM jobs WHERE id=:i AND status IN ('queued','running') FOR UPDATE",
                i=jid,
            ).first()
            # Only the approved mission runner may create its Watch session.
            if job and job.prompt.startswith(("/browse ", "/guide ")):
                q(
                    c,
                    "INSERT INTO pilot_watch(job_id) VALUES(:i) ON CONFLICT DO NOTHING",
                    i=jid,
                )
            elif not job or not job.prompt.startswith(MISSION_BROWSER_PREFIX):
                raise HTTPException(409, "The scenario has already finished")
            w = q(
                c, "SELECT * FROM pilot_watch WHERE job_id=:i FOR UPDATE", i=jid
            ).first()
            if not w or w.ended:
                raise HTTPException(409, "The window is already closed")
            if data.mode == "stop":
                q(
                    c,
                    "UPDATE jobs SET status='cancelled',result=NULL,phase=NULL WHERE id=:i",
                    i=jid,
                )
                q(
                    c,
                    "UPDATE pilot_watch SET ended=true,frame=NULL,live_frame=NULL,command=NULL WHERE job_id=:i",
                    i=jid,
                )
            elif data.mode == "pause":
                q(c, "UPDATE pilot_watch SET pause=true WHERE job_id=:i", i=jid)
            else:
                if (
                    not w.frame
                    or not w.frame.get("manual")
                    or w.command
                    or data.step != w.frame["step"]
                ):
                    raise HTTPException(409, "The frame is stale. Wait for a new frame.")
                if data.mode == "manual":
                    if not data.next or data.next.action not in _MANUAL_ACTIONS:
                        raise HTTPException(422, "Unknown action")
                    try:
                        Flow(
                            name="takeover",
                            url="https://" + w.frame["host"] + "/",
                            steps=[data.next],
                        ).check(manual=True)
                    except ValueError:
                        raise HTTPException(422, "Check the action parameters")
                    nxt = data.next.model_dump()
                else:
                    nxt = {"action": "resume"}
                q(
                    c,
                    "UPDATE pilot_watch SET command=CAST(:cmd AS jsonb),pause=:p WHERE job_id=:i",
                    i=jid,
                    p=data.mode != "resume",
                    cmd=json.dumps({"step": data.step, "next": nxt}),
                )
        return {"ok": True}


def push_live_frame(db, jid, live_frame):
    try:
        with db.begin() as c:
            q(
                c,
                "UPDATE pilot_watch SET live_frame=CAST(:f AS jsonb) WHERE job_id=:i AND NOT ended",
                i=jid,
                f=json.dumps(live_frame),
            )
    except Exception:
        pass


def checkpoint(db, jid, frame):
    with db.begin() as c:
        if not q(
            c, "SELECT 1 FROM jobs WHERE id=:i AND status='running'", i=jid
        ).scalar():
            raise JobError("Cancelled")
        if frame:
            q(
                c,
                "UPDATE pilot_watch SET frame=CAST(:f AS jsonb),command=NULL WHERE job_id=:i",
                i=jid,
                f=json.dumps(frame),
            )
        w = q(
            c, "SELECT * FROM pilot_watch WHERE job_id=:i FOR UPDATE", i=jid
        ).first()
        if not w or w.ended:
            raise JobError("Cancelled")
        if not w.frame:
            return None
        if w.frame.get("manual"):
            return w.command
        if w.pause:
            return {"step": w.frame["step"], "next": {"action": "take"}}
        return {"step": w.frame["step"], "next": {"action": "continue"}}

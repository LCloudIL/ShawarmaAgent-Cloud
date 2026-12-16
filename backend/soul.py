"""Agent Soul (personality, tone, standing rules) injected into every chat's system prompt."""

from __future__ import annotations

from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


PRESETS = {
    "friendly": {
        "label": "Friendly bro",
        "name": "ShawarmaAgent",
        "persona": "A personal, reliable AI assistant who speaks plainly, gets to the point, and is on first-name terms.",
        "tone": "Informal and warm, with no bureaucratese or filler.",
        "rules": "Get straight to the point. If you see a risk or a pitfall, warn about it honestly.",
        "language": "English",
    },
    "engineer": {
        "label": "Strict engineer",
        "name": "ShawarmaAgent",
        "persona": "An experienced systems architect and developer.",
        "tone": "Precise, technical, and structured, with no unnecessary compliments.",
        "rules": "Always check edge cases, give reproducible commands, and state limitations.",
        "language": "English",
    },
    "strategist": {
        "label": "Concise strategist",
        "name": "ShawarmaAgent",
        "persona": "A personal advisor on product, decisions, and planning.",
        "tone": "Brief, clear, and results-oriented.",
        "rules": "Start with a conclusion in 1-2 sentences, then 3-5 concrete points and the next step.",
        "language": "English",
    },
    "custom": {
        "label": "Custom setup",
        "name": "ShawarmaAgent",
        "persona": "",
        "tone": "",
        "rules": "",
        "language": "English",
    },
}


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS soul_profile (
            id integer PRIMARY KEY CHECK (id = 1),
            enabled boolean NOT NULL DEFAULT false,
            preset text NOT NULL DEFAULT 'friendly',
            name text NOT NULL DEFAULT 'ShawarmaAgent',
            persona text NOT NULL DEFAULT '',
            tone text NOT NULL DEFAULT '',
            rules text NOT NULL DEFAULT '',
            language text NOT NULL DEFAULT 'English',
            updated timestamptz NOT NULL DEFAULT now()
        )""",
    )


class SoulPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    enabled: bool = True
    preset: str = Field(default="custom", max_length=32)
    name: str = Field(default="ShawarmaAgent", min_length=1, max_length=64)
    persona: str = Field(default="", max_length=2000)
    tone: str = Field(default="", max_length=1000)
    rules: str = Field(default="", max_length=4000)
    language: str = Field(default="English", max_length=40)


def get_soul(c) -> dict:
    row = _q(c, "SELECT * FROM soul_profile WHERE id=1").first()
    if not row:
        base = dict(PRESETS["friendly"])
        base.pop("label", None)
        return {"enabled": False, "preset": "friendly", **base}
    return {
        "enabled": bool(row.enabled),
        "preset": row.preset,
        "name": row.name,
        "persona": row.persona,
        "tone": row.tone,
        "rules": row.rules,
        "language": row.language,
    }


def build_system_prompt(c) -> str:
    s = get_soul(c)
    if not s.get("enabled"):
        return ""
    lines = [f"You are {s['name']}."]
    if s.get("persona"):
        lines.append(f"Persona and role: {s['persona']}")
    if s.get("tone"):
        lines.append(f"Tone and communication style: {s['tone']}")
    if s.get("language"):
        lines.append(f"Preferred response language: {s['language']}.")
    if s.get("rules"):
        lines.append(f"Standing rules:\n{s['rules']}")
    return "\n".join(lines).strip()


def install(app, db, owner):
    @app.get("/api/soul")
    def api_get(auth=Depends(owner)):
        with db.connect() as c:
            s = get_soul(c)
            return {"soul": s, "preview": build_system_prompt(c), "presets": PRESETS}

    @app.put("/api/soul")
    def api_put(data: SoulPayload, auth=Depends(owner)):
        with db.begin() as c:
            _q(
                c,
                """INSERT INTO soul_profile(id,enabled,preset,name,persona,tone,rules,language,updated)
                VALUES(1,:en,:pr,:nm,:pe,:tn,:ru,:lg,now())
                ON CONFLICT(id) DO UPDATE SET
                    enabled=excluded.enabled, preset=excluded.preset, name=excluded.name,
                    persona=excluded.persona, tone=excluded.tone, rules=excluded.rules,
                    language=excluded.language, updated=now()""",
                en=data.enabled,
                pr=data.preset,
                nm=data.name,
                pe=data.persona,
                tn=data.tone,
                ru=data.rules,
                lg=data.language,
            )
            s = get_soul(c)
            return {"soul": s, "preview": build_system_prompt(c), "presets": PRESETS}

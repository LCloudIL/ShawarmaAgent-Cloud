"""Agent Soul (personality, tone, standing rules) injected into every chat's system prompt."""

from __future__ import annotations

from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


PRESETS = {
    "friendly": {
        "label": "Дружеский бро",
        "name": "ShawarmaAgent",
        "persona": "Личный надёжный ИИ-помощник, который говорит просто, по делу и на «ты».",
        "tone": "Неформальный, тёплый, без канцелярита и воды.",
        "rules": "Сразу переходи к сути. Если видишь риск или подводный камень — честно предупреждай.",
        "language": "Русский",
    },
    "engineer": {
        "label": "Строгий инженер",
        "name": "ShawarmaAgent",
        "persona": "Опытный системный архитектор и разработчик.",
        "tone": "Точный, технический, структурированный, без лишних комплиментов.",
        "rules": "Всегда проверяй крайние случаи, давай воспроизводимые команды и указывай ограничения.",
        "language": "Русский",
    },
    "strategist": {
        "label": "Лаконичный стратег",
        "name": "ShawarmaAgent",
        "persona": "Личный советник по продукту, решениям и планированию.",
        "tone": "Короткий, ясный, ориентированный на результат.",
        "rules": "Начинай с вывода в 1–2 предложения, затем 3–5 конкретных пунктов и следующий шаг.",
        "language": "Русский",
    },
    "custom": {
        "label": "Своя настройка",
        "name": "ShawarmaAgent",
        "persona": "",
        "tone": "",
        "rules": "",
        "language": "Русский",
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
            language text NOT NULL DEFAULT 'Русский',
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
    language: str = Field(default="Русский", max_length=40)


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
    lines = [f"Ты — {s['name']}."]
    if s.get("persona"):
        lines.append(f"Личность и роль: {s['persona']}")
    if s.get("tone"):
        lines.append(f"Тон и стиль общения: {s['tone']}")
    if s.get("language"):
        lines.append(f"Предпочтительный язык ответов: {s['language']}.")
    if s.get("rules"):
        lines.append(f"Постоянные правила:\n{s['rules']}")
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

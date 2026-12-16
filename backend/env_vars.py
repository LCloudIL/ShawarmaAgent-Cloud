"""Encrypted user Environment Variables for Linux sandbox & skills, with .env import preview."""

from __future__ import annotations

import re
from typing import Literal
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import provider_vault
else:
    import provider_vault


def _q(c, sql, **params):
    return c.execute(text(sql), params)


_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_FORBIDDEN_EXACT = {
    "PATH",
    "HOME",
    "USER",
    "SHELL",
    "PWD",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "SECRET_KEY",
    "APP_PASSWORD",
    "DATABASE_URL",
    "REDIS_URL",
    "POSTGRES_PASSWORD",
    "OPENAI_API_KEY_INTERNAL",
    "TOTP_FILE",
    "NODE_OPTIONS",
    "BASH_ENV",
    "ENV",
    "IFS",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
}
_FORBIDDEN_PREFIXES = ("LD_", "DYLD_", "PYTHON", "RUNNER_", "ENABLE_", "CLOUD_")


def is_allowed_key(name: str) -> bool:
    if not _KEY_RE.fullmatch(name or ""):
        return False
    if name in _FORBIDDEN_EXACT:
        return False
    if any(name.startswith(p) for p in _FORBIDDEN_PREFIXES):
        return False
    return True


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS user_env_vars (
            id text PRIMARY KEY,
            key text UNIQUE NOT NULL,
            value_enc text NOT NULL,
            note text NOT NULL DEFAULT '',
            updated timestamptz NOT NULL DEFAULT now()
        )""",
    )


def _mask(plain: str) -> str:
    if not plain:
        return ""
    if len(plain) <= 6:
        return "••••••"
    return plain[:2] + "••••" + plain[-4:]


def _serialize(row) -> dict:
    try:
        plain = provider_vault.decrypt_secret(row.value_enc)
    except Exception:
        plain = ""
    return {
        "id": row.id,
        "key": row.key,
        "masked": _mask(plain),
        "length": len(plain),
        "note": row.note,
        "updated": row.updated.isoformat() if getattr(row, "updated", None) else None,
    }


def parse_dotenv(raw_text: str) -> list[dict]:
    """Parse standard .env lines into [{key, value, valid, reason}]."""
    out = []
    seen = set()
    for line in (raw_text or "").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("export "):
            s = s[7:].strip()
        if "=" not in s:
            continue
        k, _, v = s.partition("=")
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
            v = v[1:-1]
        if k in seen:
            continue
        seen.add(k)
        valid = is_allowed_key(k) and len(v) <= 8192 and "\x00" not in v
        reason = (
            ""
            if valid
            else (
                "Системное или недопустимое имя переменной"
                if not is_allowed_key(k)
                else "Значение слишком длинное или содержит NUL"
            )
        )
        out.append({"key": k, "value": v, "valid": valid, "reason": reason})
    return out[:100]


def sandbox_env(c) -> dict[str, str]:
    """Return decrypted user env vars safe for injection into gVisor runner."""
    rows = _q(c, "SELECT key, value_enc FROM user_env_vars ORDER BY key").all()
    env: dict[str, str] = {}
    for r in rows:
        if not is_allowed_key(r.key):
            continue
        try:
            env[r.key] = provider_vault.decrypt_secret(r.value_enc)
        except Exception:
            continue
    return env


def redact_secrets(c, text_out: str) -> str:
    """Scrub any stored secret value (len >= 6) from stdout/stderr before returning to user."""
    if not text_out:
        return text_out
    out = text_out
    for val in sandbox_env(c).values():
        if val and len(val) >= 6 and val in out:
            out = out.replace(val, "[redacted]")
    return out


class EnvVarPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    key: str = Field(min_length=1, max_length=64)
    value: str = Field(min_length=1, max_length=8192)
    note: str = Field(default="", max_length=200)


class DotenvPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    raw_text: str = Field(min_length=1, max_length=64000)
    conflict_mode: Literal["overwrite", "skip"] = "skip"


def install(app, db, owner):
    @app.get("/api/env-vars")
    def api_list(auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(c, "SELECT * FROM user_env_vars ORDER BY key").all()
            return {"vars": [_serialize(r) for r in rows]}

    @app.post("/api/env-vars")
    def api_upsert(data: EnvVarPayload, auth=Depends(owner)):
        key_name = data.key.strip()
        if not is_allowed_key(key_name):
            raise HTTPException(
                422,
                "Имя должно быть в формате UPPER_SNAKE_CASE и не совпадать с системными переменными.",
            )
        if "\x00" in data.value:
            raise HTTPException(422, "Недопустимые символы в значении.")
        enc = provider_vault.encrypt_secret(data.value)
        with db.begin() as c:
            existing = _q(
                c, "SELECT id FROM user_env_vars WHERE key=:k", k=key_name
            ).first()
            if existing:
                _q(
                    c,
                    "UPDATE user_env_vars SET value_enc=:v, note=:n, updated=now() WHERE key=:k",
                    v=enc,
                    n=data.note,
                    k=key_name,
                )
            else:
                count = _q(c, "SELECT count(*) FROM user_env_vars").scalar_one()
                if count >= 100:
                    raise HTTPException(409, "Максимум 100 переменных окружения.")
                _q(
                    c,
                    "INSERT INTO user_env_vars(id,key,value_enc,note) VALUES(:id,:k,:v,:n)",
                    id=uuid4().hex,
                    k=key_name,
                    v=enc,
                    n=data.note,
                )
            row = _q(c, "SELECT * FROM user_env_vars WHERE key=:k", k=key_name).first()
            return {"var": _serialize(row)}

    @app.delete("/api/env-vars/{vid}")
    def api_delete(vid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "DELETE FROM user_env_vars WHERE id=:id", id=vid).rowcount:
                raise HTTPException(404, "Переменная не найдена")
            return {"ok": True}

    @app.post("/api/env-vars/preview-import")
    def api_preview(data: DotenvPayload, auth=Depends(owner)):
        parsed = parse_dotenv(data.raw_text)
        with db.connect() as c:
            existing = {
                r.key for r in _q(c, "SELECT key FROM user_env_vars").all()
            }
        items = []
        for p in parsed:
            status = (
                "invalid"
                if not p["valid"]
                else ("conflict" if p["key"] in existing else "new")
            )
            items.append(
                {
                    "key": p["key"],
                    "masked": _mask(p["value"]),
                    "status": status,
                    "reason": p["reason"],
                }
            )
        return {"items": items}

    @app.post("/api/env-vars/import")
    def api_import(data: DotenvPayload, auth=Depends(owner)):
        parsed = parse_dotenv(data.raw_text)
        added = 0
        updated = 0
        skipped = 0
        with db.begin() as c:
            existing = {
                r.key for r in _q(c, "SELECT key FROM user_env_vars").all()
            }
            for p in parsed:
                if not p["valid"]:
                    skipped += 1
                    continue
                enc = provider_vault.encrypt_secret(p["value"])
                if p["key"] in existing:
                    if data.conflict_mode == "overwrite":
                        _q(
                            c,
                            "UPDATE user_env_vars SET value_enc=:v, updated=now() WHERE key=:k",
                            v=enc,
                            k=p["key"],
                        )
                        updated += 1
                    else:
                        skipped += 1
                else:
                    _q(
                        c,
                        "INSERT INTO user_env_vars(id,key,value_enc,note) VALUES(:id,:k,:v,'Импорт .env')",
                        id=uuid4().hex,
                        k=p["key"],
                        v=enc,
                    )
                    existing.add(p["key"])
                    added += 1
            rows = _q(c, "SELECT * FROM user_env_vars ORDER BY key").all()
            return {
                "added": added,
                "updated": updated,
                "skipped": skipped,
                "vars": [_serialize(r) for r in rows],
            }

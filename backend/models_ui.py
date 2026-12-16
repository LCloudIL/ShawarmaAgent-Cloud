"""Owner-only model picker and usage ledger. No credentials in Postgres."""

import math
from decimal import Decimal
from typing import Optional
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import model_groups, provider, provider_vault
else:
    import model_groups, provider, provider_vault

import subscriptions


def q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    provider_vault.init(c)
    model_groups.init(c)
    q(
        c,
        """CREATE TABLE IF NOT EXISTS model_settings (
        chat_id text PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        selected text NOT NULL DEFAULT 'default', budget numeric, blocked boolean NOT NULL DEFAULT false)""",
    )
    q(
        c,
        """CREATE TABLE IF NOT EXISTS model_profiles (
        chat_id text REFERENCES chats(id) ON DELETE CASCADE, id text,
        name text NOT NULL, source text NOT NULL, model text NOT NULL,
        input_rate numeric, output_rate numeric, PRIMARY KEY(chat_id,id))""",
    )
    q(
        c,
        """CREATE TABLE IF NOT EXISTS model_usage (
        seq bigserial PRIMARY KEY, chat_id text REFERENCES chats(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(), profile text NOT NULL,
        provider text NOT NULL, model text NOT NULL, input_tokens bigint, output_tokens bigint,
        input_rate numeric, output_rate numeric, cost numeric)""",
    )
    q(
        c,
        "ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS cache_creation_tokens bigint",
    )
    q(
        c,
        "ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS cache_read_tokens bigint",
    )
    q(
        c,
        "ALTER TABLE model_settings ADD COLUMN IF NOT EXISTS thinking_level text NOT NULL DEFAULT 'off'",
    )
    q(c, "CREATE INDEX IF NOT EXISTS model_usage_chat ON model_usage(chat_id,seq)")


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    # Empty id creates a new profile. Existing connections/models are immutable.
    id: str = Field(pattern=r"^(default|[a-f0-9]{32})?$")
    name: str = Field(
        default="Профиль", min_length=1, max_length=48, pattern=r"^[^\x00-\x1f]+$"
    )
    source: str = Field(default="default", max_length=64)
    model: str = Field(
        default="", max_length=160, pattern=r"^([a-zA-Z0-9][a-zA-Z0-9_.:/@-]*)?$"
    )
    input_rate: Optional[Decimal] = Field(ge=0, max_digits=12, decimal_places=6)
    output_rate: Optional[Decimal] = Field(ge=0, max_digits=12, decimal_places=6)
    budget: Optional[Decimal] = Field(ge=0, max_digits=12, decimal_places=6)


def _all_sources(c):
    result = dict(provider.sources())
    active = provider_vault.get_default_public(c)
    if active:
        result["default"] = active["protocol"]
    for key, meta in provider_vault.vault_sources(c).items():
        result[key] = meta["protocol"]
    for grp in model_groups.list_groups(c):
        result["group:" + grp["id"]] = "group"
    return result


def _active_default_model(c):
    active = provider_vault.get_default_public(c)
    if active:
        return active["model"]
    return provider.defaults()[1]


def _lock(c, cid):
    if not q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=cid).scalar():
        raise HTTPException(404, "Чат не найден")
    q(
        c,
        "INSERT INTO model_settings(chat_id) VALUES(:cid) ON CONFLICT DO NOTHING",
        cid=cid,
    )
    return q(
        c, "SELECT * FROM model_settings WHERE chat_id=:cid FOR UPDATE", cid=cid
    ).one()


def _profiles(c, cid):
    default_model = _active_default_model(c)
    default = dict(
        id="default",
        name="По умолчанию",
        source="default",
        model=default_model,
        input_rate=None,
        output_rate=None,
    )
    profiles = {"default": default}
    for row in q(
        c,
        "SELECT id,name,source,model,input_rate,output_rate FROM model_profiles WHERE chat_id=:cid ORDER BY name,id",
        cid=cid,
    ).mappings():
        if row.id == "default":
            if row.model == default["model"]:
                default.update(input_rate=row.input_rate, output_rate=row.output_rate)
        else:
            profiles[row.id] = dict(row)
    return profiles


def _totals(c, cid):
    return q(
        c,
        """SELECT count(*) AS calls, count(*)-count(cost) AS unpriced,
        count(*)-count(input_tokens) AS unknown, coalesce(sum(cost),0) AS spent,
        coalesce(sum(input_tokens),0) AS inputs, coalesce(sum(output_tokens),0) AS outputs,
        coalesce(sum(cache_creation_tokens),0) AS cache_created,
        coalesce(sum(cache_read_tokens),0) AS cache_read
        FROM model_usage WHERE chat_id=:cid""",
        cid=cid,
    ).one()


def install(app, db, owner):
    @app.get("/api/models/{chat_id}")
    def read(chat_id: str, auth=Depends(owner)):
        with db.begin() as c:
            if not q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=chat_id).scalar():
                raise HTTPException(404, "Чат не найден")
            s = q(
                c, "SELECT * FROM model_settings WHERE chat_id=:cid", cid=chat_id
            ).first()
            last = (
                q(
                    c,
                    """SELECT model,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens,cost
                    FROM model_usage WHERE chat_id=:cid ORDER BY seq DESC LIMIT 1""",
                    cid=chat_id,
                )
                .mappings()
                .first()
            )
            return dict(
                sources=_all_sources(c),
                vault_sources=provider_vault.vault_sources(c),
                model_groups=model_groups.list_groups(c),
                default_connection=provider_vault.get_default_public(c),
                muse_models=provider.MUSE_MODELS,
                profiles=list(_profiles(c, chat_id).values()),
                selected=s.selected if s else "default",
                thinking_level=getattr(s, "thinking_level", "off") if s else "off",
                budget=s.budget if s else None,
                blocked=bool(s and s.blocked),
                totals=dict(_totals(c, chat_id)._mapping),
                last=dict(last) if last else None,
            )

    @app.put("/api/models/{chat_id}/thinking")
    def set_thinking(chat_id: str, payload: dict, auth=Depends(owner)):
        level = provider.normalize_thinking_level((payload or {}).get("thinking_level"))
        with db.begin() as c:
            _lock(c, chat_id)
            q(
                c,
                "UPDATE model_settings SET thinking_level=:lvl WHERE chat_id=:cid",
                lvl=level,
                cid=chat_id,
            )
        return {"thinking_level": level}

    @app.put("/api/models/{chat_id}")
    def save(chat_id: str, data: Settings, auth=Depends(owner)):
        with db.begin() as c:
            _lock(c, chat_id)
            profiles = _profiles(c, chat_id)
            sources = _all_sources(c)
            vault_meta = provider_vault.vault_sources(c)
            profile = profiles.get(data.id)
            if data.id and not profile:
                raise HTTPException(404, "Нет такого профиля")
            if not data.id:
                if (
                    len(profiles) >= 32
                    or not data.model
                    or ".." in data.model
                    or "//" in data.model
                ):
                    raise HTTPException(422, "Укажите модель. Максимум 32 профиля.")
                profile = dict(
                    id=uuid4().hex, name=data.name, source=data.source, model=data.model
                )
            if profile["source"] not in sources:
                raise HTTPException(422, "Подключение недоступно")
            # Enforce official Muse model list only when using the official Muse endpoint without custom URL
            is_official_muse = sources.get(profile["source"]) == "muse" and (
                not profile["source"].startswith("vault:")
                or not (
                    provider_vault.get_decrypted(c, profile["source"][6:]) or {}
                ).get("base_url")
            )
            if is_official_muse and profile["model"] not in provider.MUSE_MODELS:
                raise HTTPException(
                    422, "Выберите поддерживаемую модель Muse Standard."
                )
            if sources.get(profile["source"]) in subscriptions.NAMES and (
                data.budget is not None
                or data.input_rate is not None
                or data.output_rate is not None
            ):
                raise HTTPException(
                    422,
                    "Для подписки действуют лимиты сервиса. Не задавайте тарифы API и лимит USD.",
                )
            if (data.input_rate is None) != (data.output_rate is None) or (
                data.budget is not None and data.input_rate is None
            ):
                raise HTTPException(
                    422, "Укажите обе цены. Для лимита они обязательны."
                )
            profile.update(input_rate=data.input_rate, output_rate=data.output_rate)
            q(
                c,
                """INSERT INTO model_profiles(chat_id,id,name,source,model,input_rate,output_rate)
                     VALUES(:cid,:id,:name,:source,:model,:input_rate,:output_rate)
                     ON CONFLICT(chat_id,id) DO UPDATE SET model=excluded.model,
                     input_rate=excluded.input_rate,output_rate=excluded.output_rate""",
                cid=chat_id,
                **profile,
            )
            q(
                c,
                """UPDATE model_settings SET selected=:id,budget=:budget,
                      blocked=CASE WHEN :unlimited THEN false ELSE blocked END WHERE chat_id=:cid""",
                id=profile["id"],
                budget=data.budget,
                unlimited=data.budget is None,
                cid=chat_id,
            )
            return {"selected": profile["id"]}

    @app.delete("/api/models/{chat_id}/{profile_id}")
    def remove(chat_id: str, profile_id: str, auth=Depends(owner)):
        with db.begin() as c:
            s = _lock(c, chat_id)
            if profile_id in ("default", s.selected):
                raise HTTPException(409, "Нельзя удалить активный или основной профиль")
            q(
                c,
                "DELETE FROM model_profiles WHERE chat_id=:cid AND id=:id",
                cid=chat_id,
                id=profile_id,
            )
            return {"ok": True}


class BudgetError(provider.ProviderError):
    pass


def identity(p, sources=None):
    src_map = sources if sources is not None else provider.sources()
    return f"{src_map.get(p['source'])} · {p['model']} · {p['id']}"



CONTEXT_CAPS = (32000, 64000, 128000, 256000, 512000, 1000000)
# A forced cap is an explicit owner override: any value in this range is
# honoured even when the catalog window is smaller or unknown (the
# catalog may lag the real model, e.g. a 1000K gateway model listed as
# 128K). Without forced, only the CONTEXT_CAPS presets are accepted.
FORCED_CONTEXT_CAP_MIN = 1024
FORCED_CONTEXT_CAP_MAX = 10000000
ESTIMATE_METHOD = "heuristic_v1"


def valid_context_cap(cap, forced=False):
    """Whether a stored/submitted cap+forced pair is acceptable.

    None (inherit/auto) and 0 (explicit Auto in an override) are always
    valid; forced then has no meaning and callers normalise it to False.
    A forced cap may be any int in [1024, 10000000]; an unforced cap
    must be one of the CONTEXT_CAPS presets. Bools/floats/strings are
    rejected even when they compare equal to a preset (64000.0, True).
    """
    if cap is None:
        return True
    if isinstance(cap, bool) or not isinstance(cap, int):
        return False
    if cap == 0:
        return True
    if forced:
        return FORCED_CONTEXT_CAP_MIN <= cap <= FORCED_CONTEXT_CAP_MAX
    return cap in CONTEXT_CAPS


_CODE_SYMBOLS = set("{}[];=<>\\/_|")


def estimate_tokens(text):
    """heuristic_v1 token estimate, mirrored in the frontend.

    Deterministic approximation (no provider tokenizer): ceil(codepoints/3),
    +10% for code-like segments. Same formula drives the context indicator,
    the draft estimate and cap trimming, so numbers stay consistent.
    """
    if not text:
        return 0
    n = len(text)
    estimate = math.ceil(n / 3)
    symbols = sum(1 for ch in text if ch in _CODE_SYMBOLS)
    if "```" in text or symbols * 10 >= n:
        estimate += math.ceil(n * 0.10)
    return estimate


def estimate_message(content):
    """One chat message: content estimate + role/boundary overhead."""
    return 4 + estimate_tokens(content or "")


def context_budget(context_cap, context_window, max_output, forced=False):
    """Effective cap and input budget for an explicit cap or auto.

    effective_cap is min(cap, window) when both are known, the cap alone
    when the window is unknown, the window for auto, else None (unknown).
    A forced cap skips the min(): effective_cap is the cap itself even
    when the catalog window is smaller or unknown, and
    forced_over_window flags exactly that case (forced and (window
    unknown or cap > window)) so the UI can warn. Forced without a cap
    is meaningless and normalises to False here.
    Reserves: output = min(max_output, 25% of cap) or 25% when max_output
    is unknown; safety = max(512, 2% of cap) for estimator drift.
    """
    forced = bool(forced) and context_cap is not None
    forced_over_window = bool(
        forced and (context_window is None or context_cap > context_window)
    )
    if forced:
        effective = context_cap
    elif context_cap is not None and context_window is not None:
        effective = min(context_cap, context_window)
    elif context_cap is not None:
        effective = context_cap
    else:
        effective = context_window
    if effective is None:
        return {
            "effective_cap": None,
            "output_reserve": None,
            "safety_reserve": None,
            "input_budget": None,
            "context_cap_forced": forced,
            "forced_over_window": forced_over_window,
        }
    quarter = math.floor(effective * 0.25)
    output_reserve = min(max_output, quarter) if max_output else quarter
    safety_reserve = max(512, math.ceil(effective * 0.02))
    return {
        "effective_cap": effective,
        "output_reserve": output_reserve,
        "safety_reserve": safety_reserve,
        "input_budget": max(0, effective - output_reserve - safety_reserve),
        "context_cap_forced": forced,
        "forced_over_window": forced_over_window,
    }


def history_row_tokens(row):
    prompt = row["prompt"] if isinstance(row, dict) else row.prompt
    result = row["result"] if isinstance(row, dict) else row.result
    return estimate_message((prompt or "")[:3000]) + estimate_message(
        (result or "")[:3000]
    )


def trim_history(rows, input_budget, fixed_tokens):
    """Keep newest history rows that fit the budget, chronological order.

    rows are newest-first (as queried). Stops at the first row that does
    not fit: older rows are dropped first, the summary is never dropped
    here (it is part of fixed_tokens). Returns (kept_rows, kept_tokens).
    """
    if input_budget is None:
        return list(reversed(rows)), sum(history_row_tokens(r) for r in rows)
    remaining = input_budget - fixed_tokens
    kept, kept_tokens = [], 0
    for row in rows:
        cost = history_row_tokens(row)
        if cost > remaining:
            break
        kept.append(row)
        kept_tokens += cost
        remaining -= cost
    return list(reversed(kept)), kept_tokens


def _settings_row(c, table, where, **values):
    # table/where are constants from effective_settings, never user input.
    if not q(c, "SELECT to_regclass(:t) IS NOT NULL", t=table).scalar():
        return None
    # Legacy/minimal schemas may lack either column; a missing cap reads
    # as NULL (inherit/auto) and a missing forced flag as false, exactly
    # like rows written before the forced column existed.
    columns = {
        r[0]
        for r in q(
            c,
            """SELECT column_name FROM information_schema.columns
            WHERE table_name=:t
            AND column_name IN ('context_cap','context_cap_forced')""",
            t=table,
        ).all()
    }
    cap_column = "context_cap" if "context_cap" in columns else "NULL AS context_cap"
    forced_column = (
        "context_cap_forced"
        if "context_cap_forced" in columns
        else "false AS context_cap_forced"
    )
    row = q(
        c,
        f"SELECT provider_id,model_id,thinking_level,use_memory,use_history,{cap_column},{forced_column} FROM {table} WHERE {where}",
        **values,
    ).mappings().first()
    return dict(row) if row else None


def effective_settings(c, chat_id):
    """Resolve chat settings: per-chat override -> global defaults -> current.

    Safety rules (preserve working state):
    - A chat with an explicit model profile (model_settings.selected !=
      'default') never silently changes model/thinking/memory/history from
      global defaults; only an explicit per-chat override row applies.
    - A per-chat override row, when present, is authoritative for the model
      pair too: provider/model NULL there means the chat model, global
      defaults do not leak in.
    - thinking 'auto' maps to 'off' (current behaviour: no thinking option).
    Returns provider_id/model_id (both or neither), thinking_level,
    use_memory, use_history, source ('override'|'global'|'current'),
    context_cap (None = auto), context_cap_forced (bool, inherited
    together with the cap) and context_cap_source
    ('override'|'global'|'auto').
    """
    has_flags = q(
        c,
        """SELECT count(*) FROM information_schema.columns
        WHERE table_name='chats' AND column_name IN ('use_memory','use_history')""",
    ).scalar() == 2
    chat = q(
        c,
        "SELECT use_memory,use_history FROM chats WHERE id=:cid"
        if has_flags
        else "SELECT true AS use_memory, true AS use_history FROM chats WHERE id=:cid",
        cid=chat_id,
    ).mappings().first()
    if chat is None:
        raise provider.ProviderError("Chat unavailable.")
    model = q(
        c,
        "SELECT selected,thinking_level FROM model_settings WHERE chat_id=:cid",
        cid=chat_id,
    ).mappings().first()
    explicit = bool(model and model["selected"] not in (None, "default"))
    current_thinking = (model["thinking_level"] if model else None) or "off"
    local = _settings_row(c, "chat_setting_overrides", "chat_id=:cid", cid=chat_id)
    # Global row is also read when a local override exists, but only so a
    # NULL context_cap in the override can inherit the global cap. Model
    # pair/thinking/memory/history stay authoritative in the override row.
    # Explicit-profile chats never inherit anything global.
    global_row = (
        None
        if explicit
        else _settings_row(c, "global_chat_defaults", "id=1")
    )
    global_values = global_row if local is None else None
    chosen = local if local is not None else global_values
    pid = mid = None
    source = "current"
    if chosen and chosen.get("provider_id") and chosen.get("model_id"):
        pid, mid = chosen["provider_id"], chosen["model_id"]
        source = "override" if local is not None else "global"
    if local is not None:
        thinking = local.get("thinking_level") or current_thinking
        use_memory, use_history = local["use_memory"], local["use_history"]
    elif global_values is not None:
        # An explicit thinking choice in model_settings wins over defaults.
        thinking = (
            current_thinking
            if current_thinking != "off"
            else (global_values.get("thinking_level") or current_thinking)
        )
        use_memory = global_values["use_memory"]
        use_history = global_values["use_history"]
    else:
        thinking = current_thinking
        use_memory, use_history = chat["use_memory"], chat["use_history"]
    # Context cap resolves independently: override cap -> global cap ->
    # auto (None). A NULL cap in an override row inherits the global cap;
    # explicit-profile chats only take an override cap.
    # context_cap tri-state: NULL inherits, 0 is explicit Auto (no cap,
    # blocks a global cap), a menu value is an explicit cap.
    # context_cap_forced travels with the cap as one pair: an override
    # cap brings its own forced flag, an inherited global cap brings the
    # global flag, and explicit Auto (0) resets forced to False. A
    # forced flag stored next to a NULL cap never applies on its own.
    # Legacy rows read forced as False (missing column/NULL).
    context_cap = None
    context_cap_forced = False
    cap_source = "auto"
    if local is not None and local.get("context_cap") is not None:
        if local["context_cap"] == 0:
            context_cap, cap_source = None, "override"
        else:
            context_cap, cap_source = local["context_cap"], "override"
            context_cap_forced = bool(local.get("context_cap_forced"))
    elif global_row is not None and global_row.get("context_cap"):
        context_cap, cap_source = global_row["context_cap"], "global"
        context_cap_forced = bool(global_row.get("context_cap_forced"))
    if context_cap is not None and not valid_context_cap(
        context_cap, context_cap_forced
    ):
        # Legacy/hand-edited value (custom cap without forced, forced
        # cap outside 1024..10000000): ignore rather than break
        # generation, and do not fall back to the other row's cap.
        context_cap, context_cap_forced, cap_source = None, False, "auto"
    settings_source = (
        "override" if local is not None else "global" if global_values else "current"
    )
    return {
        "provider_id": pid,
        "model_id": mid,
        "thinking_level": provider.normalize_thinking_level(
            "off" if thinking == "auto" else thinking
        ),
        "use_memory": bool(use_memory),
        "use_history": bool(use_history),
        "source": source,
        "context_cap": context_cap,
        "context_cap_forced": context_cap_forced,
        "context_cap_source": cap_source,
        "sources": {
            "model": source,
            "thinking_level": settings_source,
            "use_memory": settings_source,
            "use_history": settings_source,
            "context_cap": cap_source,
        },
    }


def effective_model_info(c, chat_id, eff=None):
    """Provider/model that generation will use, with catalog metadata.

    Metadata comes only from provider_models; unknown stays None. When the
    provider is unknown the catalog is consulted only if the model id is
    unambiguous (exactly one catalog row).
    """
    if eff is None:
        eff = effective_settings(c, chat_id)
    provider_id, model_id = eff.get("provider_id"), eff.get("model_id")
    provider_name = None
    source = eff.get("source", "current")
    if provider_id:
        row = q(
            c,
            "SELECT name FROM provider_connections WHERE id=:id",
            id=provider_id,
        ).mappings().first() if q(
            c, "SELECT to_regclass('provider_connections') IS NOT NULL"
        ).scalar() else None
        provider_name = row["name"] if row else None
    info_selected = None
    if not provider_id:
        model_row = q(
            c,
            "SELECT selected FROM model_settings WHERE chat_id=:cid",
            cid=chat_id,
        ).mappings().first()
        selected = model_row["selected"] if model_row else "default"
        info_selected = selected
        profile = None
        if selected and selected != "default":
            profile = q(
                c,
                "SELECT source,model FROM model_profiles WHERE chat_id=:cid AND id=:id",
                cid=chat_id,
                id=selected,
            ).mappings().first()
        if profile:
            model_id = profile["model"]
            source = "current"
            if profile["source"].startswith("vault:"):
                provider_id = profile["source"][6:]
                row = q(
                    c,
                    "SELECT name FROM provider_connections WHERE id=:id",
                    id=provider_id,
                ).mappings().first()
                provider_name = row["name"] if row else None
            else:
                provider_name = profile["source"]
        else:
            active = provider_vault.get_default_public(c)
            if active:
                provider_id, model_id = active["id"], active["model"]
                provider_name = active.get("name")
                source = "current"
            else:
                try:
                    provider_name, model_id = provider.defaults()
                except Exception:
                    provider_name, model_id = None, None
    meta = None
    if model_id and q(
        c, "SELECT to_regclass('provider_models') IS NOT NULL"
    ).scalar():
        if provider_id:
            meta = q(
                c,
                """SELECT context_window,max_output,supports_reasoning
                FROM provider_models WHERE provider_id=:p AND model_id=:m""",
                p=provider_id,
                m=model_id,
            ).mappings().first()
        else:
            rows = q(
                c,
                """SELECT context_window,max_output,supports_reasoning
                FROM provider_models WHERE model_id=:m LIMIT 2""",
                m=model_id,
            ).mappings().all()
            meta = rows[0] if len(rows) == 1 else None
    return {
        "provider_id": provider_id,
        "provider_name": provider_name,
        "model_id": model_id,
        "source": source,
        "context_window": meta["context_window"] if meta else None,
        "max_output": meta["max_output"] if meta else None,
        "supports_reasoning": (
            meta["supports_reasoning"]
            if meta and meta["supports_reasoning"] is not None
            else None
        ),
        "selected_profile": info_selected,
    }


def _override_connection(c, provider_id, model_id):
    """Decrypted connection iff the pair exists in the catalog, else None."""
    available = q(
        c,
        """SELECT to_regclass('provider_connections') IS NOT NULL
        AND to_regclass('provider_models') IS NOT NULL""",
    ).scalar()
    if not available:
        return None
    exists = q(
        c,
        """SELECT 1 FROM provider_connections p
        JOIN provider_models m ON m.provider_id=p.id
        WHERE p.id=:pid AND m.model_id=:mid""",
        pid=provider_id,
        mid=model_id,
    ).first()
    if not exists:
        return None
    return provider_vault.get_decrypted(c, provider_id)


def _override_profile(c, chat_id, provider_id, model_id):
    """Tariff for an override pair from the chat's own model profiles.

    If several profiles share source/model with different rates, the first
    by id wins deterministically (documented ambiguity).
    """
    row = q(
        c,
        """SELECT input_rate,output_rate FROM model_profiles
        WHERE chat_id=:cid AND source=:source AND model=:model
        AND input_rate IS NOT NULL AND output_rate IS NOT NULL
        ORDER BY id LIMIT 1""",
        cid=chat_id,
        source="vault:" + provider_id,
        model=model_id,
    ).mappings().first()
    return {
        "source": "vault:" + provider_id,
        "model": model_id,
        "input_rate": row["input_rate"] if row else None,
        "output_rate": row["output_rate"] if row else None,
    }


def generate(
    db,
    chat_id,
    messages,
    progress=None,
    *,
    thinking_progress=None,
    on_meta=None,
    expected=None,
    model_override=None,
    settings_snapshot=None,
) -> str:
    # Serialize the budget check and debit per chat, never across chats.
    with db.begin() as c:
        s = _lock(c, chat_id)
        sources = _all_sources(c)
        profiles = _profiles(c, chat_id)
        p = profiles.get(s.selected) or profiles["default"]
        thinking_level = provider.normalize_thinking_level(
            getattr(s, "thinking_level", "off")
        )
        if expected is not None and identity(p, sources) != expected:
            raise provider.ProviderError("Profile changed")

        # Specialist override (strict: no fallback) wins over settings model.
        # Settings model (per-chat override / global defaults) is not applied
        # when expected pins the chat profile identity (inbox/missions/swarm).
        requested = model_override
        strict = model_override is not None
        if expected is None:
            settings = effective_settings(c, chat_id)
            thinking_level = settings["thinking_level"]
            if requested is None and settings["provider_id"]:
                requested = (settings["provider_id"], settings["model_id"])
            # Job snapshot (enqueue-time chat model/thinking) wins over live
            # settings, but never over a specialist override. A snapshot
            # pair that vanished falls back like settings (strict=False).
            snap = settings_snapshot if isinstance(settings_snapshot, dict) else None
            if snap and snap.get("selected_profile") in profiles:
                # Freeze non-Vault/env model route via the chat profile.
                p = profiles[snap["selected_profile"]]
            if snap:
                if snap.get("thinking_level"):
                    thinking_level = provider.normalize_thinking_level(
                        "off"
                        if snap["thinking_level"] == "auto"
                        else snap["thinking_level"]
                    )
                if (
                    model_override is None
                    and snap.get("provider_id")
                    and snap.get("model_id")
                ):
                    requested = (snap["provider_id"], snap["model_id"])
                    strict = False

        forced = False
        vault_conn = None
        if requested is not None:
            if (
                not isinstance(requested, (tuple, list))
                or len(requested) != 2
                or not all(isinstance(x, str) and x for x in requested)
            ):
                raise provider.ProviderError("Invalid model override.")
            pid, mid = requested
            vault_conn = _override_connection(c, pid, mid)
            if vault_conn is None:
                if strict:
                    raise provider.ProviderError(
                        "Подключение или модель специалиста недоступны."
                    )
                # Settings point at a deleted provider/model: keep the chat
                # working on its current model instead of failing every job.
                requested = None
            else:
                forced = True
                p = _override_profile(c, chat_id, pid, mid)

        ri, ro = p["input_rate"], p["output_rate"]
        if s.budget is not None and (
            s.blocked
            or ri is None
            or ro is None
            or _totals(c, chat_id).spent >= s.budget
        ):
            # For an override this fires before any provider call when the
            # tariff of the specialist model is unknown.
            raise BudgetError("Проверьте лимит и тариф в настройках модели.")

        if forced:
            name = sources.get(p["source"]) or pid
            group_id = None
        else:
            name = sources.get(p["source"])
            if not name:
                raise provider.ProviderError("Connection unavailable.")
            group_id = p["source"][6:] if p["source"].startswith("group:") else None
            vault_conn = None
            if not group_id:
                if p["source"].startswith("vault:"):
                    vault_conn = provider_vault.get_decrypted(c, p["source"][6:])
                    if not vault_conn:
                        raise provider.ProviderError("Подключение провайдера было удалено.")
                elif s.selected == "default":
                    vault_conn = provider_vault.get_default(c)

        def request():
            options = {}
            if thinking_level != "off":
                options["thinking_level"] = thinking_level
            if progress:
                options["progress"] = progress
            if thinking_progress:
                options["thinking_progress"] = thinking_progress
            if group_id:
                reply, info = model_groups.generate_for_group(
                    db, group_id, messages, **options
                )
                if on_meta:
                    on_meta(info)
                return reply
            if vault_conn is not None:
                active_conn = vault_conn
                if active_conn.get("auth_type") == "oauth":
                    try:
                        import oauth as oauth_mod

                        active_conn = oauth_mod.refresh(db, active_conn)
                    except Exception:
                        pass
                chosen_model = (
                    p["model"]
                    if forced or s.selected != "default"
                    else active_conn["model"]
                )
                return provider.generate_connection(
                    active_conn, messages, model=chosen_model, **options
                )
            if s.selected == "default":
                return provider.generate(messages, **options)
            return provider.generate(
                messages, source=p["source"], model=p["model"], **options
            )

        # With no limit release the row before parallel specialist calls.
        if s.budget is None:
            c.commit()
            result = request()
            with db.begin() as ledger:
                return record(ledger, chat_id, s, p, name, result)
        return record(c, chat_id, s, p, name, request())

def record(c, chat_id, s, p, name, result):
    ri, ro = p["input_rate"], p["output_rate"]
    i, o = getattr(result, "tokens", None) or (None, None)
    cc, cr = getattr(result, "cache_tokens", None) or (None, None)
    cost = None
    if i is not None and o is not None and ri is not None and ro is not None:
        cost = (i * ri + o * ro) / Decimal(1000000)
    elif s.budget is not None:
        q(
            c,
            "UPDATE model_settings SET blocked=true WHERE chat_id=:cid",
            cid=chat_id,
        )
    actual_model = (
        getattr(result, "meta", {}).get("model")
        if isinstance(getattr(result, "meta", None), dict)
        else None
    ) or p["model"]
    actual_provider = (
        getattr(result, "meta", {}).get("provider_name")
        if isinstance(getattr(result, "meta", None), dict)
        else None
    ) or name
    q(
        c,
        """INSERT INTO model_usage(chat_id,profile,provider,model,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens,input_rate,output_rate,cost)
                VALUES(:cid,:profile,:name,:model,:i,:o,:cc,:cr,:ri,:ro,:cost)""",
        cid=chat_id,
        profile=s.selected,
        name=actual_provider,
        model=actual_model,
        i=i,
        o=o,
        cc=cc,
        cr=cr,
        ri=ri,
        ro=ro,
        cost=cost,
    )
    return result if isinstance(result, provider.Reply) else str(result)

"""Usage & Cost Analytics dashboard endpoint (daily bars, by-model, by-provider, cache savings)."""

from __future__ import annotations

from fastapi import Depends, Query
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    # Uses existing model_usage table created by models_ui.init(c)
    pass


def compute_stats(c, days: int = 30) -> dict:
    days = max(1, min(365, int(days)))
    rows = (
        _q(
            c,
            """SELECT
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                provider,
                model,
                coalesce(input_tokens, 0) AS input_tokens,
                coalesce(output_tokens, 0) AS output_tokens,
                coalesce(cache_creation_tokens, 0) AS cache_creation_tokens,
                coalesce(cache_read_tokens, 0) AS cache_read_tokens,
                coalesce(input_rate, 0) AS input_rate,
                coalesce(cost, 0) AS cost
            FROM model_usage
            WHERE created_at >= now() - (:d || ' days')::interval
            ORDER BY created_at ASC""",
            d=days,
        )
        .mappings()
        .all()
    )

    by_day: dict[str, dict] = {}
    by_model: dict[str, dict] = {}
    by_provider: dict[str, dict] = {}
    total_calls = 0
    total_cost = 0.0
    total_in = 0
    total_out = 0
    total_cache_read = 0
    total_cache_created = 0
    total_cache_saved = 0.0

    for r in rows:
        total_calls += 1
        cost = float(r["cost"] or 0)
        inp = int(r["input_tokens"] or 0)
        out = int(r["output_tokens"] or 0)
        cc = int(r["cache_creation_tokens"] or 0)
        cr = int(r["cache_read_tokens"] or 0)
        in_rate = float(r["input_rate"] or 0)
        # Anthropic Prompt Cache reads cost 10% of base input rate -> 90% saved.
        # If no custom rate was set, estimate conservatively with $3/1M input rate.
        eff_rate = in_rate if in_rate > 0 else 3.0
        saved = (cr * eff_rate * 0.9) / 1_000_000.0 if cr > 0 else 0.0

        total_cost += cost
        total_in += inp
        total_out += out
        total_cache_created += cc
        total_cache_read += cr
        total_cache_saved += saved

        day_key = r["day"]
        d = by_day.setdefault(
            day_key,
            {
                "date": day_key,
                "calls": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cache_read_tokens": 0,
                "cost": 0.0,
                "cache_saved_usd": 0.0,
            },
        )
        d["calls"] += 1
        d["input_tokens"] += inp
        d["output_tokens"] += out
        d["cache_read_tokens"] += cr
        d["cost"] = round(d["cost"] + cost, 6)
        d["cache_saved_usd"] = round(d["cache_saved_usd"] + saved, 6)

        m_key = r["model"] or "unknown"
        m = by_model.setdefault(
            m_key,
            {
                "model": m_key,
                "provider": r["provider"] or "",
                "calls": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cache_read_tokens": 0,
                "cost": 0.0,
            },
        )
        m["calls"] += 1
        m["input_tokens"] += inp
        m["output_tokens"] += out
        m["cache_read_tokens"] += cr
        m["cost"] = round(m["cost"] + cost, 6)

        p_key = r["provider"] or "unknown"
        p = by_provider.setdefault(
            p_key,
            {
                "provider": p_key,
                "calls": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cost": 0.0,
            },
        )
        p["calls"] += 1
        p["input_tokens"] += inp
        p["output_tokens"] += out
        p["cost"] = round(p["cost"] + cost, 6)

    return {
        "days": days,
        "summary": {
            "calls": total_calls,
            "cost_usd": round(total_cost, 6),
            "input_tokens": total_in,
            "output_tokens": total_out,
            "cache_creation_tokens": total_cache_created,
            "cache_read_tokens": total_cache_read,
            "cache_saved_usd": round(total_cache_saved, 6),
        },
        "daily": sorted(by_day.values(), key=lambda x: x["date"]),
        "by_model": sorted(by_model.values(), key=lambda x: (-x["cost"], -x["calls"])),
        "by_provider": sorted(by_provider.values(), key=lambda x: (-x["cost"], -x["calls"])),
    }


def install(app, db, owner):
    @app.get("/api/usage/stats")
    def api_usage_stats(days: int = Query(default=30, ge=1, le=365), auth=Depends(owner)):
        with db.connect() as c:
            return compute_stats(c, days=days)

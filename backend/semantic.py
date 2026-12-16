"""Optional multilingual semantic ranking. Off unless separately configured by owner."""

import hashlib, os, math
import httpx
from sqlalchemy import text


def init(c):
    c.execute(
        text(
            """CREATE TABLE IF NOT EXISTS memory_vectors(entry text PRIMARY KEY REFERENCES library_entries(id) ON DELETE CASCADE, fingerprint text, embedding double precision[])"""
        )
    )


def normalize(v):
    if not 1 <= len(v) <= 4096:
        raise ValueError()
    length = math.sqrt(sum(x * x for x in v))
    if not length or not math.isfinite(length):
        raise ValueError()
    return [float(x) / length for x in v]


def rank(c, cid, prompt):
    key = os.getenv("MEMORY_EMBEDDING_KEY")
    if not key or prompt.startswith("/"):
        return {}
    records = c.execute(
        text(
            """SELECT e.id,e.title,e.body,v.fingerprint,v.embedding FROM library_entries e LEFT JOIN memory_vectors v ON v.entry=e.id WHERE e.enabled AND e.relevant AND (e.chat_id IS NULL OR e.chat_id=:cid) ORDER BY e.updated DESC LIMIT 100"""
        ),
        {"cid": cid},
    ).all()
    if not records:
        return {}
    pending = []
    saved = {}
    for r in records:
        body = (r.title + "\n" + r.body)[:1600]
        fingerprint = hashlib.sha256(body.encode()).hexdigest()
        if r.fingerprint == fingerprint:
            saved[r.id] = r.embedding
        elif len(pending) < 12:
            pending.append((r.id, body, fingerprint))
    try:
        response = httpx.post(
            "https://api.openai.com/v1/embeddings",
            headers={"Authorization": "Bearer " + key},
            json={
                "model": "text-embedding-3-small",
                "dimensions": 512,
                "input": [prompt[:1600]] + [b for _, b, _ in pending],
            },
            timeout=8,
            follow_redirects=False,
        )
        response.raise_for_status()
        vectors = {
            r["index"]: normalize(r["embedding"]) for r in response.json()["data"]
        }
        query = vectors[0]
        for n, (i, _, fp) in enumerate(pending, 1):
            saved[i] = vectors[n]
            c.execute(
                text(
                    """INSERT INTO memory_vectors(entry,fingerprint,embedding) SELECT id,:fp,:vec FROM library_entries WHERE id=:id ON CONFLICT(entry) DO UPDATE SET fingerprint=excluded.fingerprint,embedding=excluded.embedding"""
                ),
                dict(fp=fp, vec=saved[i], id=i),
            )
        scores = {i: sum(x * y for x, y in zip(query, v)) for i, v in saved.items()}
        return {
            i: s
            for i, s in sorted(scores.items(), key=lambda kv: -kv[1])[:5]
            if s >= 0.38
        }
    except (ValueError, KeyError, TypeError, httpx.HTTPError):
        return {}

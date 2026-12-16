"""Dynamic remote MCP Hub: encrypted headers, JSON import, tool discovery, per-chat toggles."""

from __future__ import annotations

import ipaddress
import json
import os
import socket
from typing import Literal, Optional
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import pilot, provider_vault
else:
    import pilot, provider_vault


def _q(c, sql, **params):
    return c.execute(text(sql), params)


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS mcp_servers (
            id text PRIMARY KEY,
            name text NOT NULL,
            url text NOT NULL,
            transport text NOT NULL DEFAULT 'streamable_http',
            headers_enc text NOT NULL DEFAULT '',
            enabled boolean NOT NULL DEFAULT true,
            tools_json jsonb NOT NULL DEFAULT '[]',
            last_status text NOT NULL DEFAULT 'idle',
            last_error text NOT NULL DEFAULT '',
            updated timestamptz NOT NULL DEFAULT now()
        )""",
    )
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS chat_mcp_overrides (
            chat_id text REFERENCES chats(id) ON DELETE CASCADE,
            server_id text REFERENCES mcp_servers(id) ON DELETE CASCADE,
            enabled boolean NOT NULL,
            PRIMARY KEY (chat_id, server_id)
        )""",
    )


def _validate_mcp_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    parts = urlsplit(url)
    allow_local = os.getenv("ALLOW_LOCAL_MCP") == "1"
    if parts.scheme not in (("https", "http") if allow_local else ("https",)):
        if parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1"):
            if not allow_local:
                raise HTTPException(
                    422,
                    "Для MCP требуется HTTPS-адрес (или ALLOW_LOCAL_MCP=1 для локальных сервисов).",
                )
        else:
            raise HTTPException(422, "Неверный URL MCP-сервера (требуется https://).")
    if not parts.hostname or parts.username is not None or parts.fragment:
        raise HTTPException(422, "Недопустимый URL MCP-сервера.")
    if not allow_local:
        try:
            ip = ipaddress.ip_address(parts.hostname)
            if pilot._is_forbidden_ip(ip):
                raise HTTPException(422, "Приватные и внутренние адреса заблокированы.")
        except ValueError:
            try:
                infos = socket.getaddrinfo(
                    parts.hostname, parts.port or 443, type=socket.SOCK_STREAM
                )
                for info in infos:
                    ip = ipaddress.ip_address(info[4][0])
                    if pilot._is_forbidden_ip(ip):
                        raise HTTPException(
                            422, "Адрес MCP-сервера указывает на внутреннюю сеть."
                        )
            except socket.gaierror:
                # Allow saving offline/configured URLs; discovery will verify live reachability.
                pass
    return url


def _encrypt_headers(headers: dict) -> str:
    clean = {
        str(k).strip(): str(v).strip()
        for k, v in (headers or {}).items()
        if str(k).strip() and str(v).strip()
    }
    if not clean:
        return ""
    return provider_vault.encrypt_secret(json.dumps(clean, ensure_ascii=False))


def _decrypt_headers(enc: str) -> dict:
    if not enc:
        return {}
    try:
        data = json.loads(provider_vault.decrypt_secret(enc))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _mask_headers(headers: dict) -> dict:
    return {
        k: (v[:4] + "••••" + v[-3:] if len(v) > 9 else "••••••")
        for k, v in (headers or {}).items()
    }


def _public_row(row) -> dict:
    tools = row.tools_json if isinstance(row.tools_json, list) else json.loads(row.tools_json or "[]")
    headers = _decrypt_headers(row.headers_enc)
    return {
        "id": row.id,
        "name": row.name,
        "url": row.url,
        "transport": row.transport,
        "headers_masked": _mask_headers(headers),
        "header_count": len(headers),
        "enabled": bool(row.enabled),
        "tools": tools,
        "tool_count": len(tools),
        "last_status": row.last_status,
        "last_error": row.last_error,
        "updated": row.updated.isoformat() if getattr(row, "updated", None) else None,
    }


def _parse_jsonrpc_body(raw: bytes, content_type: str) -> dict:
    text_body = raw.decode("utf-8", errors="replace").strip()
    if "text/event-stream" in (content_type or "").lower() or text_body.startswith("data:"):
        for line in text_body.splitlines():
            if line.startswith("data:"):
                chunk = line[5:].strip()
                if chunk and chunk != "[DONE]":
                    return json.loads(chunk)
        raise ValueError("Пустой SSE-ответ MCP-сервера")
    return json.loads(text_body)


def rpc_call(url: str, headers: dict, method: str, params: dict, timeout: float = 12.0):
    """Execute MCP JSON-RPC 2.0 handshake + method over Streamable HTTP."""
    req_headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
        **headers,
    }
    with httpx.Client(timeout=timeout, headers=req_headers, follow_redirects=False) as client:
        def post(name, args, req_id):
            payload = {"jsonrpc": "2.0", "method": name, "params": args}
            if req_id is not None:
                payload["id"] = req_id
            with client.stream("POST", url, json=payload) as r:
                r.raise_for_status()
                if req_id is None:
                    return None
                if "mcp-session-id" in r.headers:
                    client.headers["Mcp-Session-Id"] = r.headers["mcp-session-id"]
                buf = bytearray()
                for chunk in r.iter_bytes(8192):
                    buf.extend(chunk)
                    if len(buf) > 512_000:
                        raise ValueError("Слишком большой ответ MCP-сервера")
                data = _parse_jsonrpc_body(bytes(buf), r.headers.get("content-type", ""))
                if "error" in data:
                    err = data["error"]
                    msg = err.get("message") if isinstance(err, dict) else str(err)
                    raise ValueError(msg or "Ошибка MCP JSON-RPC")
                return data.get("result")

        hello = post(
            "initialize",
            {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "ShawarmaAgentCLOUD", "version": "1.0.0-rc.6"},
            },
            1,
        )
        version = (hello or {}).get("protocolVersion") or "2025-06-18"
        client.headers["MCP-Protocol-Version"] = version
        try:
            post("notifications/initialized", {}, None)
        except Exception:
            pass
        return post(method, params, 2)


def discover_server(db, server_id: str) -> dict:
    with db.connect() as c:
        row = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=server_id).first()
        if not row:
            raise HTTPException(404, "MCP-сервер не найден")
        url = row.url
        headers = _decrypt_headers(row.headers_enc)
    try:
        res = rpc_call(url, headers, "tools/list", {})
        raw_tools = (res or {}).get("tools") or []
        tools = [
            {
                "name": str(t.get("name") or "")[:120],
                "description": str(t.get("description") or "")[:300],
                "inputSchema": t.get("inputSchema") or {"type": "object", "properties": {}},
                "readOnly": bool((t.get("annotations") or {}).get("readOnlyHint")),
            }
            for t in raw_tools[:100]
            if isinstance(t, dict) and t.get("name")
        ]
        with db.begin() as c:
            _q(
                c,
                """UPDATE mcp_servers SET tools_json=:tj, last_status='ok', last_error='', updated=now()
                WHERE id=:id""",
                id=server_id,
                tj=json.dumps(tools, ensure_ascii=False),
            )
            updated = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=server_id).first()
            return _public_row(updated)
    except Exception as exc:
        err = str(exc)[:240]
        with db.begin() as c:
            _q(
                c,
                """UPDATE mcp_servers SET last_status='error', last_error=:e, updated=now()
                WHERE id=:id""",
                id=server_id,
                e=err,
            )
            updated = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=server_id).first()
            return _public_row(updated)


def chat_active_servers(c, chat_id: str) -> list[dict]:
    rows = _q(c, "SELECT * FROM mcp_servers ORDER BY name, id").all()
    overrides = {
        r.server_id: bool(r.enabled)
        for r in _q(
            c,
            "SELECT server_id, enabled FROM chat_mcp_overrides WHERE chat_id=:cid",
            cid=chat_id,
        ).all()
    }
    out = []
    for r in rows:
        effective = overrides.get(r.id, bool(r.enabled))
        item = _public_row(r)
        item["chat_enabled"] = effective
        item["overridden"] = r.id in overrides
        out.append(item)
    return out


def chat_tools_catalog(c, chat_id: str) -> tuple[dict[str, str], dict[str, tuple[str, str]]]:
    """Return (tool_descriptions, tool_key -> (server_id, remote_tool_name)) for a chat."""
    desc: dict[str, str] = {}
    routing: dict[str, tuple[str, str]] = {}
    for srv in chat_active_servers(c, chat_id):
        if not srv["chat_enabled"]:
            continue
        for t in srv["tools"]:
            key = f"mcp:{srv['id'][:8]}:{t['name']}"
            desc[key] = (
                f"[{srv['name']}] {t.get('description') or ''} "
                + json.dumps(t.get("inputSchema") or {}, ensure_ascii=False)[:900]
            ).strip()
            routing[key] = (srv["id"], t["name"])
    return desc, routing


def call_tool(db, server_id: str, tool_name: str, arguments: dict):
    with db.connect() as c:
        row = _q(c, "SELECT url, headers_enc FROM mcp_servers WHERE id=:id", id=server_id).first()
        if not row:
            raise ValueError("MCP-сервер не найден")
        url = row.url
        headers = _decrypt_headers(row.headers_enc)
    res = rpc_call(url, headers, "tools/call", {"name": tool_name, "arguments": arguments})
    return (res or {}).get("content", res)


class McpServerPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=8, max_length=512)
    transport: Literal["streamable_http", "sse"] = "streamable_http"
    headers: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True


class McpJsonImport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    raw_json: str = Field(min_length=2, max_length=64000)


class ChatMcpToggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled_ids: list[str] = Field(default_factory=list, max_length=100)


def parse_import_json(raw_json: str) -> list[dict]:
    """Parse Claude Desktop / Cursor {"mcpServers": {...}} or list of server objects."""
    try:
        parsed = json.loads(raw_json)
    except json.JSONDecodeError as exc:
        raise HTTPException(422, f"Некорректный JSON: {exc.msg}")
    items = []
    if isinstance(parsed, dict) and isinstance(parsed.get("mcpServers"), dict):
        for name, cfg in parsed["mcpServers"].items():
            if not isinstance(cfg, dict):
                continue
            url = cfg.get("url") or cfg.get("serverUrl") or cfg.get("endpoint") or ""
            if not url:
                continue
            items.append(
                {
                    "name": str(name)[:80],
                    "url": str(url),
                    "transport": "sse" if str(cfg.get("transport") or "").lower() == "sse" else "streamable_http",
                    "headers": cfg.get("headers") if isinstance(cfg.get("headers"), dict) else {},
                }
            )
    elif isinstance(parsed, list):
        for idx, cfg in enumerate(parsed):
            if not isinstance(cfg, dict):
                continue
            url = cfg.get("url") or cfg.get("serverUrl") or ""
            if not url:
                continue
            items.append(
                {
                    "name": str(cfg.get("name") or f"MCP {idx + 1}")[:80],
                    "url": str(url),
                    "transport": "sse" if str(cfg.get("transport") or "").lower() == "sse" else "streamable_http",
                    "headers": cfg.get("headers") if isinstance(cfg.get("headers"), dict) else {},
                }
            )
    elif isinstance(parsed, dict) and (parsed.get("url") or parsed.get("serverUrl")):
        items.append(
            {
                "name": str(parsed.get("name") or "MCP-сервер")[:80],
                "url": str(parsed.get("url") or parsed.get("serverUrl")),
                "transport": "sse" if str(parsed.get("transport") or "").lower() == "sse" else "streamable_http",
                "headers": parsed.get("headers") if isinstance(parsed.get("headers"), dict) else {},
            }
        )
    if not items:
        raise HTTPException(
            422,
            "Не найдено ни одного удалённого MCP-сервера с полем url (поддерживаются HTTP/SSE серверы).",
        )
    return items


def install(app, db, owner):
    @app.get("/api/mcp/servers")
    def api_list(auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(c, "SELECT * FROM mcp_servers ORDER BY updated DESC, name").all()
            return {"servers": [_public_row(r) for r in rows]}

    @app.post("/api/mcp/servers")
    def api_create(data: McpServerPayload, auth=Depends(owner)):
        url = _validate_mcp_url(data.url)
        sid = uuid4().hex
        with db.begin() as c:
            _q(
                c,
                """INSERT INTO mcp_servers(id,name,url,transport,headers_enc,enabled)
                VALUES(:id,:n,:u,:tr,:he,:en)""",
                id=sid,
                n=data.name,
                u=url,
                tr=data.transport,
                he=_encrypt_headers(data.headers),
                en=data.enabled,
            )
            row = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=sid).first()
            return {"server": _public_row(row)}

    @app.put("/api/mcp/servers/{sid}")
    def api_update(sid: str, data: McpServerPayload, auth=Depends(owner)):
        url = _validate_mcp_url(data.url)
        with db.begin() as c:
            existing = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=sid).first()
            if not existing:
                raise HTTPException(404, "MCP-сервер не найден")
            he = _encrypt_headers(data.headers) if data.headers else existing.headers_enc
            _q(
                c,
                """UPDATE mcp_servers SET name=:n, url=:u, transport=:tr,
                headers_enc=:he, enabled=:en, updated=now() WHERE id=:id""",
                id=sid,
                n=data.name,
                u=url,
                tr=data.transport,
                he=he,
                en=data.enabled,
            )
            row = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=sid).first()
            return {"server": _public_row(row)}

    @app.delete("/api/mcp/servers/{sid}")
    def api_delete(sid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "DELETE FROM mcp_servers WHERE id=:id", id=sid).rowcount:
                raise HTTPException(404, "MCP-сервер не найден")
            return {"ok": True}

    @app.post("/api/mcp/servers/{sid}/discover")
    def api_discover(sid: str, auth=Depends(owner)):
        return {"server": discover_server(db, sid)}

    @app.post("/api/mcp/import-json")
    def api_import(data: McpJsonImport, auth=Depends(owner)):
        parsed = parse_import_json(data.raw_json)
        created = []
        with db.begin() as c:
            for item in parsed[:25]:
                url = _validate_mcp_url(item["url"])
                sid = uuid4().hex
                _q(
                    c,
                    """INSERT INTO mcp_servers(id,name,url,transport,headers_enc,enabled)
                    VALUES(:id,:n,:u,:tr,:he,true)""",
                    id=sid,
                    n=item["name"],
                    u=url,
                    tr=item["transport"],
                    he=_encrypt_headers(item["headers"]),
                )
                row = _q(c, "SELECT * FROM mcp_servers WHERE id=:id", id=sid).first()
                created.append(_public_row(row))
        return {"imported": len(created), "servers": created}

    @app.get("/api/chats/{cid}/mcp")
    def api_chat_mcp(cid: str, auth=Depends(owner)):
        with db.connect() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=cid).scalar():
                raise HTTPException(404, "Чат не найден")
            return {"servers": chat_active_servers(c, cid)}

    @app.put("/api/chats/{cid}/mcp")
    def api_set_chat_mcp(cid: str, data: ChatMcpToggle, auth=Depends(owner)):
        enabled_set = set(data.enabled_ids)
        with db.begin() as c:
            if not _q(c, "SELECT 1 FROM chats WHERE id=:cid", cid=cid).scalar():
                raise HTTPException(404, "Чат не найден")
            all_ids = [r.id for r in _q(c, "SELECT id FROM mcp_servers").all()]
            _q(c, "DELETE FROM chat_mcp_overrides WHERE chat_id=:cid", cid=cid)
            for sid in all_ids:
                _q(
                    c,
                    "INSERT INTO chat_mcp_overrides(chat_id,server_id,enabled) VALUES(:cid,:sid,:en)",
                    cid=cid,
                    sid=sid,
                    en=sid in enabled_set,
                )
            return {"servers": chat_active_servers(c, cid)}

"""Synchronous, text-only chat adapters, model discovery and structured error retries."""

from __future__ import annotations

import json
import os
import re
import time
from urllib.parse import quote, urlsplit

import httpx
import subscriptions


class ProviderError(RuntimeError):
    """A failure safe to report without exposing upstream bodies or credentials."""


MUSE_MODELS = ("muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1")
_DEFAULTS = {
    "muse": ("https://api.meta.ai", "v1", MUSE_MODELS[0]),
    "openai": ("https://api.openai.com", "v1", "gpt-4o-mini"),
    "openai_chat": ("https://api.openai.com", "v1", "gpt-4o-mini"),
    "openai_responses": ("https://api.openai.com", "v1", "gpt-4o-mini"),
    "anthropic": ("https://api.anthropic.com", "v1", "claude-sonnet-4-6"),
    "gemini": (
        "https://generativelanguage.googleapis.com",
        "v1beta",
        "gemini-2.5-flash",
    ),
    "copilot": ("https://api.githubcopilot.com", "", "gpt-4o"),
}
_KIND_DEFAULT_URLS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
    "openrouter": "https://openrouter.ai/api/v1",
    "xai": "https://api.x.ai/v1",
    "kimi": "https://api.kimi.com/coding/v1",
    "copilot": "https://api.githubcopilot.com",
    "muse": "https://api.meta.ai/v1",
}
_MAX_TOKENS = 2048
_TIMEOUT = httpx.Timeout(60.0, connect=10.0, write=15.0, pool=8.0)
_RETRY_BACKOFFS = (3, 5, 10, 15, 30)
_SLEEP = time.sleep  # Monkeypatchable in unit tests.


def _reasoning_params(level: str, model: str, conn: dict) -> dict:
    """OpenAI-compatible gateways differ: only opt in when configured/evidenced."""
    level = normalize_thinking_level(level)
    if level == "off":
        return {}
    declared = conn.get("reasoning_params") if isinstance(conn, dict) else None
    if isinstance(declared, dict):
        return {str(k): v for k, v in declared.items() if k in ("reasoning_effort", "thinking", "enable_thinking")}
    if re.search(r"(^|/)(o\d|gpt-5|grok-3-mini|deepseek-reasoner|kimi)", model, re.I):
        return {"reasoning_effort": level}
    return {}

_NON_CHAT_RE = re.compile(
    r"(tts|whisper|embedding|embed-|dall-e|imagen|veo|sora|moderation|rerank|transcribe|speech-)",
    re.I,
)
_REASONING_RE = re.compile(
    r"(^o[1-9]|/o[1-9]|thinking|reasoner|deepseek-r1|qwq|grok-3-mini|kimi-k2-thinking|claude-(?:3-7|(?:(?:fable|sonnet|opus)-?(?:4|5)))|gemini-2\.5)",
    re.I,
)
_VISION_RE = re.compile(
    r"(gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-sonnet-4|claude-opus-4|gemini-|vision|-vl\b|grok-2-vision|pixtral)",
    re.I,
)
_CONTEXT_PATTERNS = (
    (re.compile(r"gemini-(?:2\.|1\.5)", re.I), 1_048_576, 65_536),
    (re.compile(r"claude-(?:(?:fable|sonnet|opus|haiku)-?(?:4|5)|3-[57]|3\.)", re.I), 200_000, 16_384),
    (re.compile(r"gpt-4\.1|gpt-5", re.I), 1_000_000, 32_768),
    (re.compile(r"gpt-4o|^o[1-9]|/o[1-9]", re.I), 128_000, 16_384),
    (re.compile(r"deepseek-(?:chat|reasoner|v3|r1)", re.I), 128_000, 8_192),
    (re.compile(r"grok-[34]", re.I), 131_072, 16_384),
    (re.compile(r"kimi|moonshot", re.I), 128_000, 16_384),
    (re.compile(r"glm-4", re.I), 128_000, 8_192),
    (re.compile(r"qwen", re.I), 131_072, 8_192),
    (re.compile(r"muse-", re.I), 128_000, 4_096),
)


def is_chat_model(model_id: str) -> bool:
    return not bool(_NON_CHAT_RE.search(model_id or ""))


def infer_model_meta(model_id: str, raw: dict | None = None, *, provider_kind: str = "") -> dict:
    """Normalize heterogeneous /models metadata without inventing capabilities.

    A missing value is deliberately None: custom gateways frequently expose a
    partial OpenAI schema, and treating omission as false/128K is misleading.
    """
    raw = raw if isinstance(raw, dict) else {}
    mid = (model_id or "").strip().removeprefix("models/")
    arch = raw.get("architecture") if isinstance(raw.get("architecture"), dict) else {}
    def first(*keys):
        for obj in (raw, arch, raw.get("top_provider") if isinstance(raw.get("top_provider"), dict) else {}):
            for key in keys:
                value = obj.get(key)
                if value is not None and value != "":
                    return value
        return None
    ctx = first("context_window", "context_length", "contextWindow", "inputTokenLimit", "max_input_tokens", "max_input_tokens_limit")
    max_out = first("max_output", "max_completion_tokens", "maxCompletionTokens", "outputTokenLimit", "max_output_tokens")
    try:
        ctx = int(ctx) if ctx else None
    except (TypeError, ValueError):
        ctx = None
    try:
        max_out = int(max_out) if max_out else None
    except (TypeError, ValueError):
        max_out = None
    if not ctx or not max_out:
        for pattern, p_ctx, p_out in _CONTEXT_PATTERNS:
            if pattern.search(mid):
                ctx = ctx or p_ctx
                max_out = max_out or p_out
                break
    # Only model-family evidence or provider metadata may set limits.
    # Unknown custom models remain unknown instead of falsely claiming 128K.
    supports_reasoning = raw.get("supports_reasoning")
    if supports_reasoning is None and _REASONING_RE.search(mid):
        supports_reasoning = True
    inp = raw.get("input")
    out = raw.get("output")
    arch = raw.get("architecture") if isinstance(raw.get("architecture"), dict) else {}
    if not inp:
        inp = list(arch.get("input_modalities") or (["text", "image"] if _VISION_RE.search(mid) else ["text"]))
    if not out:
        out = list(arch.get("output_modalities") or ["text"])
    return {
        "context_window": ctx,
        "max_output": max_out,
        "supports_reasoning": supports_reasoning if isinstance(supports_reasoning, bool) else None,
        "input": inp,
        "output": out,
        "is_chat": is_chat_model(mid),
    }


def build_url(base: str, endpoint: str = "", append_v1: bool = True, version: str = "v1") -> str:
    """Normalize provider Base URL, strip pasted endpoint suffixes, optionally append /v1."""
    cleaned = (base or "").strip()
    if not cleaned:
        raise ProviderError("Invalid AI_BASE_URL.")
    if any(ch.isspace() for ch in cleaned):
        raise ProviderError("URL не должен содержать пробелы.")
    for suffix in ("/chat/completions", "/responses", "/messages", "/models"):
        if cleaned.rstrip("/").endswith(suffix) and len(cleaned) > len(suffix) + 8:
            cleaned = cleaned.rstrip("/")[: -len(suffix)]
    cleaned = cleaned.rstrip("/")
    try:
        parts = urlsplit(cleaned)
        if (
            parts.scheme not in ("http", "https")
            or not parts.hostname
            or parts.username is not None
            or parts.query
            or parts.fragment
        ):
            raise ValueError
        if (
            append_v1
            and version
            and not re.search(r"/v\d+(?:\.\d+)?(?:alpha|beta)?\d*$", parts.path)
        ):
            cleaned += "/" + version
    except ValueError:
        raise ProviderError("Invalid AI_BASE_URL.") from None
    if endpoint:
        ep = endpoint if endpoint.startswith("/") else "/" + endpoint
        return cleaned + ep
    return cleaned


def _root(default, version, *, custom=False, explicit_url="", append_v1=True):
    base = (
        explicit_url.strip()
        if explicit_url and explicit_url.strip()
        else (default if custom else os.getenv("AI_BASE_URL", "").strip() or default)
    )
    return build_url(base, "", append_v1=append_v1, version=version)


_THINKING_RE = re.compile(r"<think>([\s\S]*?)</think>", re.I)
THINKING_LEVELS = ("off", "low", "medium", "high")
_ANTHROPIC_THINKING_BUDGET = {"low": 2048, "medium": 8192, "high": 16384}
_GEMINI_THINKING_BUDGET = {"low": 1024, "medium": 4096, "high": 12288}


def normalize_thinking_level(level: str | None) -> str:
    val = (level or "off").strip().lower()
    return val if val in THINKING_LEVELS else "off"


def _request(
    provider,
    model,
    messages,
    *,
    prompt_cache=False,
    custom_url=False,
    thinking_level: str = "off",
    connection: dict | None = None,
):
    if not isinstance(messages, list) or not messages:
        raise ValueError("Expected a nonempty list of chat messages.")
    chat = []
    for item in messages:
        if (
            not isinstance(item, dict)
            or item.get("role") not in ("system", "user", "assistant")
            or not isinstance(item.get("content"), str)
        ):
            raise ValueError(
                "Expected system, user or assistant messages with text content."
            )
        chat.append({"role": item["role"], "content": item["content"]})

    image = messages[-1].get("image")
    if image and messages[-1]["role"] != "user":
        raise ValueError()

    if provider == "openai_responses":
        instructions = "\n\n".join(m["content"] for m in chat if m["role"] == "system")
        turns = [m for m in chat if m["role"] != "system"]
        if not turns:
            raise ValueError("Expected at least one non-system message.")
        inp = []
        for idx, m in enumerate(turns):
            if image and idx == len(turns) - 1:
                inp.append(
                    {
                        "role": m["role"],
                        "content": [
                            {"type": "input_text", "text": m["content"]},
                            {
                                "type": "input_image",
                                "image_url": "data:image/jpeg;base64," + image,
                            },
                        ],
                    }
                )
            else:
                inp.append({"role": m["role"], "content": m["content"]})
        body = {"model": model, "input": inp, "max_output_tokens": _MAX_TOKENS}
        if instructions:
            body["instructions"] = instructions
        return "/responses", body

    if provider in ("openai", "openai_chat", "muse", "copilot"):
        if image:
            chat[-1]["content"] = [
                {"type": "text", "text": chat[-1]["content"]},
                {
                    "type": "image_url",
                    "image_url": {"url": "data:image/jpeg;base64," + image},
                },
            ]
        if provider == "muse":
            if not custom_url and model not in MUSE_MODELS:
                raise ProviderError("Unsupported Muse model.")
            return "/chat/completions", dict(
                model=model,
                messages=chat,
                max_completion_tokens=4096,
                reasoning_effort="medium",
            )
        limit = (
            "max_completion_tokens"
            if re.search(r"(^|/)(o\d|gpt-[5-9])", model, re.I)
            else "max_tokens"
        )
        t_level = normalize_thinking_level(thinking_level)
        out_tokens = _MAX_TOKENS
        if t_level != "off":
            out_tokens = max(_MAX_TOKENS, 4096 if t_level == "low" else 8192)
        body = {
            "model": model,
            "messages": chat,
            limit: out_tokens,
        }
        if t_level != "off" and provider in ("openai", "openai_chat", "copilot"):
            body.update(_reasoning_params(t_level, model, connection or {}))
        return "/chat/completions", body

    system = "\n\n".join(m["content"] for m in chat if m["role"] == "system")
    turns = [m for m in chat if m["role"] != "system"]
    if not turns:
        raise ValueError("Expected at least one non-system message.")
    if provider == "anthropic":
        if image:
            turns[-1]["content"] = [
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/jpeg",
                        "data": image,
                    },
                },
                {"type": "text", "text": turns[-1]["content"]},
            ]
        if prompt_cache and len(turns) >= 2:
            prev = turns[-2]
            if isinstance(prev["content"], str):
                prev["content"] = [
                    {
                        "type": "text",
                        "text": prev["content"],
                        "cache_control": {"type": "ephemeral"},
                    }
                ]
            elif isinstance(prev["content"], list) and prev["content"]:
                prev["content"][-1] = {
                    **prev["content"][-1],
                    "cache_control": {"type": "ephemeral"},
                }
        t_level = normalize_thinking_level(thinking_level)
        max_tok = _MAX_TOKENS
        body = {"model": model, "messages": turns, "max_tokens": max_tok}
        if t_level != "off":
            budget = _ANTHROPIC_THINKING_BUDGET[t_level]
            body["thinking"] = {"type": "enabled", "budget_tokens": budget}
            body["max_tokens"] = budget + _MAX_TOKENS
        if system:
            if prompt_cache:
                body["system"] = [
                    {
                        "type": "text",
                        "text": system,
                        "cache_control": {"type": "ephemeral"},
                    }
                ]
            else:
                body["system"] = system
        return "/messages", body

    model = model.removeprefix("models/")
    if model in ("", ".", ".."):
        raise ProviderError("Invalid AI_MODEL.")
    t_level = normalize_thinking_level(thinking_level)
    gen_cfg = {"maxOutputTokens": _MAX_TOKENS}
    if t_level != "off":
        gen_cfg["thinkingConfig"] = {
            "thinkingBudget": _GEMINI_THINKING_BUDGET[t_level],
            "includeThoughts": True,
        }
        gen_cfg["maxOutputTokens"] = _GEMINI_THINKING_BUDGET[t_level] + _MAX_TOKENS
    body = {
        "contents": [
            {
                "role": "model" if m["role"] == "assistant" else "user",
                "parts": [{"text": m["content"]}],
            }
            for m in turns
        ],
        "generationConfig": gen_cfg,
    }
    if image:
        body["contents"][-1]["parts"].append(
            {"inlineData": {"mimeType": "image/jpeg", "data": image}}
        )
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    return "/models/" + quote(model, safe="") + ":generateContent", body


def _text(provider, data):
    if provider == "openai_responses":
        if isinstance(data.get("output_text"), str) and data["output_text"].strip():
            return data["output_text"]
        chunks = []
        for item in data.get("output") or []:
            for block in item.get("content") or []:
                if isinstance(block, dict) and isinstance(block.get("text"), str):
                    chunks.append(block["text"])
        result = "".join(chunks)
    elif provider in ("openai", "openai_chat", "muse", "copilot"):
        if provider == "muse" and data["choices"][0].get("finish_reason") != "stop":
            raise ProviderError("Muse reply did not finish normally.")
        msg = data["choices"][0]["message"]
        raw_content = msg.get("content")
        if isinstance(raw_content, list):
            result = "".join(
                b.get("text", "")
                for b in raw_content
                if isinstance(b, dict) and isinstance(b.get("text"), str)
            )
        else:
            result = raw_content
        if (not isinstance(result, str) or not result.strip()) and isinstance(
            msg.get("reasoning_content") or msg.get("reasoning"), str
        ):
            result = (msg.get("reasoning_content") or msg.get("reasoning") or "").strip()
    elif provider == "anthropic":
        result = "".join(b["text"] for b in data["content"] if b.get("type") == "text")
    else:
        parts = data["candidates"][0]["content"]["parts"]
        result = "".join(
            b["text"] for b in parts if "text" in b and not b.get("thought")
        )
    if not isinstance(result, str) or not result.strip():
        raise ProviderError("Модель вернула пустой ответ. Повторите или смените модель")
    return result


def _thinking(provider, data) -> str:
    """Extract provider reasoning/thinking text if present."""
    try:
        if provider == "anthropic":
            parts = [
                b.get("thinking") or ""
                for b in (data.get("content") or [])
                if isinstance(b, dict) and b.get("type") == "thinking"
            ]
            return "\n".join(p.strip() for p in parts if p and p.strip())
        if provider == "gemini":
            parts = [
                b.get("text") or ""
                for b in data["candidates"][0]["content"]["parts"]
                if isinstance(b, dict) and b.get("thought") and isinstance(b.get("text"), str)
            ]
            return "\n".join(p.strip() for p in parts if p and p.strip())
        if provider == "openai_responses":
            parts = []
            for item in data.get("output") or []:
                if isinstance(item, dict) and item.get("type") == "reasoning":
                    for s in item.get("summary") or []:
                        if isinstance(s, dict) and isinstance(s.get("text"), str):
                            parts.append(s["text"])
            return "\n".join(p.strip() for p in parts if p and p.strip())
        if provider in ("openai", "openai_chat", "muse", "copilot"):
            msg = data["choices"][0]["message"]
            rc = msg.get("reasoning_content") or msg.get("reasoning") or ""
            if isinstance(rc, str) and rc.strip():
                return rc.strip()
    except (KeyError, IndexError, TypeError, AttributeError):
        pass
    return ""


def _split_inline_think(text_out: str, existing_thinking: str = "") -> tuple[str, str]:
    """Extract inline <think>...</think> tags (DeepSeek R1 / QwQ / Kimi) when present."""
    matches = _THINKING_RE.findall(text_out or "")
    if not matches:
        return text_out, existing_thinking
    cleaned = _THINKING_RE.sub("", text_out).strip()
    combined = "\n".join(
        p.strip() for p in ([existing_thinking] + matches) if p and p.strip()
    )
    if not cleaned:
        return text_out, combined
    return cleaned, combined


class Reply(str):
    """A text response with optional tokens, cache counts, thinking text, and metadata."""

    def __new__(cls, text, tokens=None, cache_tokens=None, thinking="", meta=None):
        result = super().__new__(cls, text)
        result.tokens = tokens
        result.cache_tokens = cache_tokens
        result.thinking = thinking or ""
        result.meta = dict(meta) if isinstance(meta, dict) else {}
        return result


def _cache_usage(provider, data):
    if provider != "anthropic":
        return None
    try:
        u = data["usage"]
        created = int(u.get("cache_creation_input_tokens", 0) or 0)
        read = int(u.get("cache_read_input_tokens", 0) or 0)
        if created >= 0 and read >= 0 and (created or read):
            return created, read
    except (KeyError, TypeError, ValueError, AttributeError):
        pass
    return None


def _usage(provider, data):
    def count(n):
        if type(n) is not int or not 0 <= n <= 10**12:
            raise ValueError
        return n

    try:
        if provider == "gemini":
            u = data["usageMetadata"]
            prompt = count(u["promptTokenCount"])
            if "totalTokenCount" in u:
                return prompt, count(count(u["totalTokenCount"]) - prompt)
            return prompt, count(u["candidatesTokenCount"]) + count(
                u.get("thoughtsTokenCount", 0)
            )
        u = data["usage"]
        if provider == "anthropic":
            return (
                count(u["input_tokens"])
                + count(u.get("cache_creation_input_tokens", 0))
                + count(u.get("cache_read_input_tokens", 0)),
                count(u["output_tokens"]),
            )
        if provider == "openai_responses":
            return count(u["input_tokens"]), count(u["output_tokens"])
        return count(u["prompt_tokens"]), count(u["completion_tokens"])
    except (KeyError, TypeError, AttributeError, ValueError):
        return None


def _extract_relay_error(response, key: str = "") -> str:
    msg = ""
    try:
        data = response.json()
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict):
                msg = str(err.get("message") or err.get("detail") or "")
            elif isinstance(err, str):
                msg = err
            else:
                msg = str(data.get("message") or data.get("detail") or "")
    except Exception:
        pass
    msg = msg.strip().replace("\n", " ")[:240]
    if key:
        msg = msg.replace(key, "[redacted]")
    # Providers echo masked key fragments (sk-...prefix) that exact-match
    # redaction misses; never surface key-shaped tokens in errors/previews.
    msg = re.sub(r"\b(sk|pk|rk|api[_-]?key)[-_][A-Za-z0-9_-]{4,}", "[redacted]", msg, flags=re.I)
    msg = re.sub(r"\bBearer\s+[A-Za-z0-9._-]{8,}", "Bearer [redacted]", msg, flags=re.I)
    return msg


def _format_http_error(response, key: str = "") -> str:
    code = response.status_code
    relay = _extract_relay_error(response, key)
    if code in (401, 403):
        base = f"Неверный API-ключ: HTTP {code}"
        return f"{relay} ({base})" if relay else base
    if code == 400 and re.search(
        r"(context.?length|maximum context|too many tokens|prompt is too long|exceeds.*context)",
        relay,
        re.I,
    ):
        return f"Превышено контекстное окно, сократите историю ({relay})" if relay else "Превышено контекстное окно, сократите историю"
    if relay:
        return f"{relay} (HTTP {code})"
    return f"AI provider returned HTTP {code}."


def defaults():
    name = os.getenv("AI_PROVIDER", "openai").strip().lower()
    if name in ("", "ui"):
        return "ui", os.getenv("AI_MODEL", "").strip() or "не настроено"
    if name in subscriptions.NAMES:
        return name, os.getenv("AI_MODEL", "").strip() or "auto"
    if name not in _DEFAULTS:
        raise ProviderError("Unknown AI_PROVIDER.")
    return name, os.getenv("AI_MODEL", "").strip() or _DEFAULTS[name][2]


def env_default_ready() -> bool:
    name = os.getenv("AI_PROVIDER", "openai").strip().lower()
    if name in ("", "ui"):
        return False
    if name in subscriptions.NAMES:
        return subscriptions.enabled(name)
    if name == "muse":
        return bool(os.getenv("MUSE_API_KEY", "").strip())
    if name in _DEFAULTS:
        return bool(os.getenv("AI_API_KEY", "").strip())
    return False


def _send(
    provider,
    url,
    endpoint,
    headers,
    body,
    key,
    progress=None,
    *,
    thinking_progress=None,
    retries: bool = False,
    timeout_seconds: float | None = None,
):
    req_timeout = (
        httpx.Timeout(float(timeout_seconds), connect=5.0, write=10.0, pool=5.0)
        if timeout_seconds
        else (
            httpx.Timeout(100.0, connect=5.0, write=10.0, pool=5.0)
            if provider == "muse"
            else _TIMEOUT
        )
    )
    if progress and provider in ("openai", "openai_chat") and os.getenv("AI_STREAM", "0") == "1":
        # Try streaming with usage, fall back to stream without stream_options on 400/422,
        # and gracefully fall back to non-streaming POST if the upstream relay doesn't speak SSE cleanly.
        for with_usage in (True, False):
            stream_body = dict(body, stream=True)
            if with_usage:
                stream_body["stream_options"] = {"include_usage": True}
            try:
                with httpx.stream(
                    "POST",
                    url + endpoint,
                    headers=headers,
                    json=stream_body,
                    timeout=req_timeout,
                    follow_redirects=False,
                ) as r:
                    if r.status_code in (401, 403):
                        r.read()
                        raise ProviderError(_format_http_error(r, key))
                    if r.status_code in (400, 422) and with_usage:
                        continue
                    if not r.is_success:
                        r.read()
                        if r.status_code >= 500 or r.status_code == 429:
                            break  # fall through to retryable non-stream path
                        raise ProviderError(_format_http_error(r, key))
                    ctype = (r.headers.get("content-type") or "").lower()
                    if "application/json" in ctype and "text/event-stream" not in ctype:
                        raw_json = r.read()
                        data = json.loads(raw_json)
                        text_out = _text(provider, data)
                        thinking_out = _thinking(provider, data)
                        text_out, thinking_out = _split_inline_think(text_out, thinking_out)
                        if key:
                            text_out = text_out.replace(key, "[redacted]")
                            thinking_out = thinking_out.replace(key, "[redacted]")
                        if thinking_out and thinking_progress:
                            thinking_progress(thinking_out)
                        progress(text_out)
                        return Reply(
                            text_out,
                            _usage(provider, data),
                            _cache_usage(provider, data),
                            thinking=thinking_out,
                        )
                    return _stream(
                        r.iter_lines(),
                        progress,
                        key,
                        thinking_progress=thinking_progress,
                    )
            except ProviderError as pe:
                if "Неверный API-ключ" in str(pe) or "HTTP 401" in str(pe) or "HTTP 403" in str(pe):
                    raise
                if with_usage:
                    continue
                break  # graceful fallback to non-streaming POST
            except httpx.TimeoutException:
                if not retries:
                    raise ProviderError("AI provider timed out.") from None
                break
            except (httpx.HTTPError, httpx.InvalidURL, ValueError):
                if with_usage:
                    continue
                break  # graceful fallback to non-streaming POST

    max_attempts = (1 + len(_RETRY_BACKOFFS)) if retries else 1
    rate_retried = False
    for attempt in range(max_attempts):
        try:
            response = httpx.post(
                url + endpoint,
                headers=headers,
                json=body,
                timeout=req_timeout,
                follow_redirects=False,
                **({"trust_env": False} if provider == "muse" else {}),
            )
        except httpx.TimeoutException:
            if retries and attempt < len(_RETRY_BACKOFFS):
                _SLEEP(_RETRY_BACKOFFS[attempt])
                continue
            raise ProviderError("AI provider timed out.") from None
        except (httpx.HTTPError, httpx.InvalidURL, ValueError):
            if retries and attempt < len(_RETRY_BACKOFFS):
                _SLEEP(_RETRY_BACKOFFS[attempt])
                continue
            raise ProviderError("AI request failed.") from None

        if response.is_success:
            try:
                data = response.json()
                text_out = _text(provider, data)
                thinking_out = _thinking(provider, data)
                text_out, thinking_out = _split_inline_think(text_out, thinking_out)
                if key:
                    text_out = text_out.replace(key, "[redacted]")
                    thinking_out = thinking_out.replace(key, "[redacted]")
                if thinking_out and thinking_progress:
                    thinking_progress(thinking_out)
                return Reply(
                    text_out,
                    _usage(provider, data),
                    _cache_usage(provider, data),
                    thinking=thinking_out,
                )
            except ProviderError:
                raise
            except (KeyError, IndexError, TypeError, AttributeError, ValueError):
                raise ProviderError("Invalid AI provider response.") from None

        code = response.status_code
        if code in (401, 403, 400):
            raise ProviderError(_format_http_error(response, key))
        if code == 429 and retries and not rate_retried:
            rate_retried = True
            ra = response.headers.get("retry-after", "")
            try:
                wait_s = min(30, max(1, int(float(ra))))
            except ValueError:
                wait_s = 5
            _SLEEP(wait_s)
            continue
        if code >= 500 and retries and attempt < len(_RETRY_BACKOFFS):
            _SLEEP(_RETRY_BACKOFFS[attempt])
            continue
        raise ProviderError(_format_http_error(response, key))
    raise ProviderError("AI request failed.")


def _protocol_for_conn(conn: dict) -> str:
    kind = conn["kind"]
    api_format = (conn.get("api_format") or "chat").strip().lower()
    if kind in ("openai", "openai_compat", "openrouter", "xai", "kimi"):
        if api_format == "responses" and kind in ("openai", "openai_compat"):
            return "openai_responses"
        return "openai_chat"
    if kind in ("anthropic", "anthropic_compat"):
        return "anthropic"
    if kind == "gemini":
        return "gemini"
    if kind == "copilot":
        return "copilot"
    if kind == "muse":
        return "muse"
    raise ProviderError("Unsupported provider type.")


def _headers_for_conn(protocol: str, conn: dict, key: str, prompt_cache: bool) -> dict:
    if protocol == "anthropic":
        if conn.get("auth_type") == "oauth":
            headers = {
                "Authorization": "Bearer " + key,
                "anthropic-version": "2023-06-01",
            }
        else:
            headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
        if prompt_cache:
            headers["anthropic-beta"] = "prompt-caching-2024-07-31"
    elif protocol == "gemini":
        headers = {"x-goog-api-key": key}
    elif protocol == "copilot":
        bearer = key
        if not conn.get("oauth_manual"):
            try:
                import oauth as oauth_mod

                bearer = oauth_mod.exchange_copilot_token(conn.get("id", "copilot"), key)
            except Exception:
                bearer = key
        headers = {
            "Authorization": "Bearer " + bearer,
            "Copilot-Integration-Id": "vscode-chat",
            "Editor-Version": "vscode/1.95.0",
            "Editor-Plugin-Version": "copilot-chat/0.22.0",
        }
    else:
        headers = {"Authorization": "Bearer " + key} if key else {}
    ua = (conn.get("custom_user_agent") or "").strip()
    if ua:
        headers["User-Agent"] = ua
    return headers


def generate_connection(
    conn: dict,
    messages: list,
    *,
    model=None,
    progress=None,
    thinking_progress=None,
    thinking_level: str = "off",
    retries=True,
) -> str:
    """Execute a request using an owner-configured Web UI connection (from provider_vault)."""
    kind = conn["kind"]
    protocol = _protocol_for_conn(conn)
    key = (conn.get("api_key") or "").strip()
    is_local = bool(conn.get("allow_empty_key")) or (
        (conn.get("template_id") or "") in ("ollama", "lmstudio")
    )
    if not is_local and (not key or not key.isascii() or not key.isprintable()):
        raise ProviderError("Missing or invalid API key.")
    default_url, version, fallback_model = _DEFAULTS[protocol]
    explicit_url = (conn.get("base_url") or "").strip()
    if not explicit_url and kind in _KIND_DEFAULT_URLS:
        explicit_url = _KIND_DEFAULT_URLS[kind]
    if kind in ("openai_compat", "anthropic_compat") and not explicit_url:
        raise ProviderError("Custom Base URL is required for compatible provider.")
    chosen_model = (model or conn.get("model") or fallback_model).strip()
    if not chosen_model:
        raise ProviderError("Model ID is required.")
    prompt_cache = bool(conn.get("prompt_cache")) and protocol == "anthropic"
    append_v1 = bool(conn.get("append_v1", True))
    url = _root(
        default_url,
        version,
        custom=True,
        explicit_url=explicit_url,
        append_v1=append_v1,
    )
    endpoint, body = _request(
        protocol,
        chosen_model,
        messages,
        prompt_cache=prompt_cache,
        custom_url=bool(explicit_url),
        thinking_level=thinking_level,
        connection=conn,
    )
    headers = _headers_for_conn(protocol, conn, key, prompt_cache)
    return _send(
        protocol,
        url,
        endpoint,
        headers,
        body,
        key,
        progress=progress,
        thinking_progress=thinking_progress,
        retries=retries,
        timeout_seconds=conn.get("idle_timeout_seconds"),
    )


def list_models(conn: dict) -> list[dict]:
    """Fetch available models from the provider's /models endpoint in a unified shape."""
    protocol = _protocol_for_conn(conn)
    key = (conn.get("api_key") or "").strip()
    default_url, version, _ = _DEFAULTS[protocol]
    explicit_url = (conn.get("base_url") or "").strip()
    if not explicit_url and conn.get("kind") in _KIND_DEFAULT_URLS:
        explicit_url = _KIND_DEFAULT_URLS[conn["kind"]]
    append_v1 = bool(conn.get("append_v1", True))
    base = _root(
        default_url,
        version,
        custom=True,
        explicit_url=explicit_url,
        append_v1=append_v1,
    )
    headers = _headers_for_conn(protocol, conn, key, prompt_cache=False)
    timeout = httpx.Timeout(20.0, connect=5.0)
    results: list[dict] = []
    seen: set[str] = set()

    def add_item(mid: str, name: str = "", owned_by: str = "", raw: dict | None = None):
        mid = (mid or "").strip()
        if not mid or mid in seen:
            return
        seen.add(mid)
        meta = infer_model_meta(mid, raw, provider_kind=conn.get("kind", ""))
        results.append(
            {
                "id": mid,
                "name": (name or mid).strip(),
                "owned_by": (owned_by or conn.get("kind") or "").strip(),
                "context_window": meta["context_window"],
                "max_output": meta["max_output"],
                "supports_reasoning": meta["supports_reasoning"],
                "input": meta["input"],
                "output": meta["output"],
                "is_chat": meta["is_chat"],
            }
        )

    try:
        if protocol == "anthropic":
            after_id = None
            for _ in range(10):
                url = f"{base}/models?limit=1000" + (
                    f"&after_id={quote(after_id, safe='')}" if after_id else ""
                )
                r = httpx.get(url, headers=headers, timeout=timeout, follow_redirects=False)
                if not r.is_success:
                    raise ProviderError(f"HTTP {r.status_code}")
                data = r.json()
                items = data.get("data") or []
                for item in items:
                    add_item(
                        item.get("id", ""),
                        item.get("display_name") or item.get("id", ""),
                        "anthropic",
                        item,
                    )
                if not data.get("has_more") or not data.get("last_id"):
                    break
                after_id = data["last_id"]
        elif protocol == "gemini":
            r = httpx.get(
                f"{base}/models", headers=headers, timeout=timeout, follow_redirects=False
            )
            if not r.is_success:
                raise ProviderError(f"HTTP {r.status_code}")
            data = r.json()
            for item in data.get("models") or []:
                methods = item.get("supportedGenerationMethods") or []
                if methods and "generateContent" not in methods:
                    continue
                mid = (item.get("name") or "").removeprefix("models/")
                add_item(
                    mid,
                    item.get("displayName") or mid,
                    "google",
                    item,
                )
        else:
            r = httpx.get(
                f"{base}/models", headers=headers, timeout=timeout, follow_redirects=False
            )
            if not r.is_success:
                raise ProviderError(f"HTTP {r.status_code}")
            data = r.json()
            items = data.get("data") if isinstance(data, dict) else data
            if not isinstance(items, list):
                items = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                mid = item.get("id") or ""
                add_item(
                    mid,
                    item.get("name") or mid,
                    item.get("owned_by") or conn.get("kind") or "",
                    item,
                )
    except ProviderError:
        raise
    except httpx.TimeoutException:
        raise ProviderError("Таймаут запроса списка моделей") from None
    except (httpx.HTTPError, ValueError) as exc:
        raise ProviderError(f"Ошибка сети: {type(exc).__name__}") from None

    return results


def sources():
    # The alias is bound to a provider; its key cannot be routed to another host.
    result = {"default": defaults()[0]}
    if result["default"] != "muse" and os.getenv("MUSE_API_KEY", "").strip():
        result["muse_api"] = "muse"
    for service in subscriptions.NAMES:
        if subscriptions.enabled(service):
            result["plan_" + service] = service
    for var in os.environ:
        match = re.fullmatch(
            r"AI_PROFILE_(OPENAI|ANTHROPIC|GEMINI)_([A-Z][A-Z0-9_]{0,31})_API_KEY", var
        )
        if match and os.environ[var].strip():
            result[match[1] + "_" + match[2]] = match[1].lower()
    return result


def generate(
    messages: list,
    *,
    source="default",
    model=None,
    progress=None,
    thinking_progress=None,
    thinking_level: str = "off",
) -> str:
    """Never retry or follow redirects. Only the default connection uses AI_BASE_URL."""
    provider = sources().get(source)
    if not provider:
        raise ProviderError("Unknown model connection.")
    if provider == "ui":
        raise ProviderError(
            "Провайдер не настроен. Откройте «Студия → Модели и расходы» и добавьте API-ключ."
        )
    if provider in subscriptions.NAMES:
        return Reply(subscriptions.generate(provider, model or defaults()[1], messages))
    custom = source != "default"
    if provider == "muse":
        if not custom and os.getenv("AI_BASE_URL", "").strip():
            raise ProviderError("Muse requires the official endpoint.")
        key = os.getenv("MUSE_API_KEY", "").strip()
    else:
        key = os.getenv(
            "AI_PROFILE_" + source + "_API_KEY" if custom else "AI_API_KEY", ""
        ).strip()
    if not key or not key.isascii() or not key.isprintable():
        raise ProviderError("Missing or invalid AI_API_KEY.")
    default, version, fallback = _DEFAULTS[provider]
    model = model or (fallback if custom else defaults()[1])
    url = _root(default, version, custom=custom or provider == "muse")
    endpoint, body = _request(
        provider, model, messages, thinking_level=thinking_level
    )
    if provider == "anthropic":
        headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    elif provider == "gemini":
        headers = {"x-goog-api-key": key}
    else:
        headers = {"Authorization": "Bearer " + key}
    return _send(
        provider,
        url,
        endpoint,
        headers,
        body,
        key,
        progress=progress,
        thinking_progress=thinking_progress,
    )


def _stream(lines, progress, key, *, thinking_progress=None):
    from time import monotonic

    last = 0
    last_think = 0
    tokens = None
    answer = ""
    thinking = ""
    last_emitted = ""
    finished = False

    def _finish():
        clean_answer, clean_think = _split_inline_think(answer, thinking)
        if not clean_answer.strip() and clean_think.strip():
            clean_answer = clean_think
        if not clean_answer.strip():
            raise ProviderError("Empty response")
        if key:
            clean_answer = clean_answer.replace(key, "[redacted]")
            clean_think = clean_think.replace(key, "[redacted]")
        if clean_think and thinking_progress:
            thinking_progress(clean_think)
        if clean_answer != last_emitted:
            progress(clean_answer)
        return Reply(clean_answer, tokens, thinking=clean_think)

    for line in lines:
        if not line.startswith("data:"):
            continue
        raw = line[5:].strip()
        if not raw:
            continue
        if raw == "[DONE]":
            return _finish()
        try:
            item = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(item, dict):
            continue
        if isinstance(item.get("error"), dict) and item["error"].get("message"):
            msg = str(item["error"]["message"])[:240]
            if key:
                msg = msg.replace(key, "[redacted]")
            raise ProviderError(msg)
        if item.get("usage"):
            tokens = _usage("openai", item)
        if item.get("choices"):
            c0 = item["choices"][0] or {}
            if c0.get("finish_reason") is not None:
                finished = True
            delta = c0.get("delta") or c0.get("message") or {}
            rc = delta.get("reasoning_content") or delta.get("reasoning") or ""
            if rc:
                thinking += rc
                if len(thinking) > 50000:
                    thinking = thinking[:50000]
                if thinking_progress and monotonic() - last_think > 0.2:
                    thinking_progress(thinking.replace(key, "[redacted]") if key else thinking)
                    last_think = monotonic()
            dc = delta.get("content")
            if isinstance(dc, list):
                chunk = "".join(
                    b.get("text", "")
                    for b in dc
                    if isinstance(b, dict) and isinstance(b.get("text"), str)
                )
            elif isinstance(dc, str):
                chunk = dc
            else:
                chunk = ""
            if chunk:
                answer += chunk
                if len(answer) > 50000:
                    raise ProviderError("Response too large")
                if monotonic() - last > 0.15:
                    emitted = answer.replace(key, "[redacted]") if key else answer
                    progress(emitted)
                    last_emitted = emitted
                    last = monotonic()
    if finished and (answer.strip() or thinking.strip()):
        return _finish()
    raise ProviderError("Stream interrupted")

"""Optional subscription-backed text providers. Only the official tools manage account sign-in."""

import os, re
from urllib.parse import urlsplit
import httpx
from fastapi import HTTPException, Depends

NAMES = {"chatgpt": "ChatGPT", "copilot": "GitHub Copilot"}
BASE = {"chatgpt": "http://chatgpt:8787", "copilot": "http://copilot:8787"}


class Unavailable(Exception):
    pass


def enabled(name):
    return name in BASE and os.getenv("ENABLE_" + name.upper()) == "1"


def call(name, action, body=None):
    if not enabled(name):
        raise Unavailable("Профиль подписки не установлен на сервере.")
    try:
        with httpx.Client(
            timeout=httpx.Timeout(150 if action == "generate" else 25, connect=3),
            trust_env=False,
            follow_redirects=False,
        ) as c:
            uri = BASE[name] + "/" + action
            r = c.get(uri) if action == "status" else c.post(uri, json=body or {})
            r.raise_for_status()
            result = r.json()
            if not isinstance(result, dict):
                raise ValueError()
            return result
    except (ValueError, httpx.HTTPError):
        raise Unavailable(
            "Сервис подписки не ответил. Проверьте вход, модель и доступную квоту. Автоматического переключения на платный API нет."
        ) from None


def status(name):
    item = {
        "id": name,
        "label": NAMES[name],
        "enabled": enabled(name),
        "connected": False,
        "available": False,
        "plan": None,
    }
    if enabled(name):
        try:
            data = call(name, "status")
            item["available"] = True
            item["connected"] = data.get("connected") is True
            if isinstance(data.get("plan"), str) and re.fullmatch(
                r"[A-Za-z0-9 _+.-]{1,40}", data["plan"]
            ):
                item["plan"] = data["plan"]
        except Unavailable:
            pass
    return item


def generate(name, model, messages):
    if any(m.get("image") for m in messages):
        raise Unavailable(
            "В профиле подписки доступен текст. Уберите фото или выберите API с поддержкой изображений."
        )
    if not isinstance(model, str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}", model
    ):
        raise Unavailable("Уточните модель подписки.")
    clean = [dict(role=m["role"], content=m["content"]) for m in messages]
    if sum(len(m["content"]) for m in clean) > 90000:
        raise Unavailable("Сократите запрос и подключённые фрагменты.")
    result = call(name, "generate", {"model": model, "messages": clean}).get("text")
    if not isinstance(result, str) or not result.strip():
        raise Unavailable("Подписка не вернула текст.")
    return result[:50000]


def init(c):
    pass


def install(app, db, owner):
    @app.get("/api/subscriptions")
    def overview(auth=Depends(owner)):
        return [status(name) for name in NAMES]

    @app.post("/api/subscriptions/chatgpt/login")
    def start(auth=Depends(owner)):
        try:
            page = call("chatgpt", "login").get("authorizationUrl", "")
            url = urlsplit(page)
            if (
                url.scheme != "https"
                or url.netloc != "auth.openai.com"
                or url.path != "/api/accounts/authorize"
                or url.fragment
            ):
                raise ValueError()
            return {"authorizationUrl": page}
        except (Unavailable, TypeError, ValueError):
            raise HTTPException(
                503, "Вход недоступен. Проверьте настройки Sign in with ChatGPT."
            ) from None

    @app.get("/api/subscriptions/chatgpt/models")
    def models(auth=Depends(owner)):
        try:
            choices = call("chatgpt", "models")["models"]
            return [
                v
                for v in choices
                if isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,140}", v)
            ][:100]
        except (Unavailable, TypeError, KeyError):
            raise HTTPException(
                503, "Обновите авторизацию или проверьте права доступа к подписке."
            ) from None

    @app.post("/api/subscriptions/{name}/logout")
    def end(name: str, auth=Depends(owner)):
        try:
            r = call(name, "logout")
            if r.get("ok") is not True and r.get("connected") is not False:
                raise ValueError()
            return {"ok": True, "revoked": r.get("revoked")}
        except (Unavailable, ValueError):
            raise HTTPException(503, "Не удалось подтвердить выход.") from None

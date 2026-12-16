import os
from unittest.mock import patch
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import subscriptions as s, provider


@pytest.mark.parametrize("name", ["chatgpt", "copilot"])
def test_plans(monkeypatch, name):
    monkeypatch.setenv("ENABLE_" + name.upper(), "1")
    monkeypatch.setenv("AI_PROVIDER", name)
    monkeypatch.setenv("AI_MODEL", "auto")
    monkeypatch.delenv("AI_API_KEY", raising=False)
    payload = [{"role": "user", "content": "Test"}]
    with patch.object(s, "call", return_value={"text": "ok"}) as request, patch(
        "httpx.post"
    ) as default_api:
        assert provider.generate(payload) == "ok"
        request.assert_called_once_with(
            name, "generate", {"model": "auto", "messages": payload}
        )
        default_api.assert_not_called()
        request.side_effect = s.Unavailable("Disconnected")
        with pytest.raises(s.Unavailable):
            provider.generate(payload)
        default_api.assert_not_called()
        with pytest.raises(s.Unavailable):
            provider.generate([dict(payload[0], image="fixture")])


def test_account_routes(monkeypatch):
    def owner():
        raise HTTPException(401)

    app = FastAPI()
    s.install(app, None, owner)
    with TestClient(app) as c:
        assert c.get("/api/subscriptions").status_code == 401
        app.dependency_overrides[owner] = lambda: True
        with patch.object(
            s, "call", return_value={"authorizationUrl": "https://bad.invalid"}
        ) as call:
            assert c.post("/api/subscriptions/chatgpt/login").status_code == 503
            call.return_value = {
                "authorizationUrl": "https://auth.openai.com/api/accounts/authorize?test=1"
            }
            assert c.post("/api/subscriptions/chatgpt/login").is_success
            call.return_value = {"models": ["model-1", "<html>"]}
            assert c.get("/api/subscriptions/chatgpt/models").json() == ["model-1"]

import pytest
import tools_runtime as t
import provider
import httpx


def test_math():
    assert t.calculate("2*(1+5)/3") == 4
    with pytest.raises(ValueError):
        t.calculate("abs(100)")
    assert t.call("stats", {"values": [1, 5, 3]}, t.catalogue())["median"] == 3
    with pytest.raises(ValueError):
        t.call("other", {}, t.catalogue())


def test_mcp(monkeypatch):
    import json

    def handle(req):
        data = json.loads(req.content)
        if data["method"] == "notifications/initialized":
            return httpx.Response(202)
        items = [
            dict(name=name, inputSchema={}, annotations={"readOnlyHint": safe})
            for name, safe in [("sum", True), ("post", False), ("hidden", True)]
        ]
        r = {
            "initialize": {"protocolVersion": "2025-06-18"},
            "tools/list": {"tools": items},
            "tools/call": {"content": [{"text": "42"}]},
        }[data["method"]]
        return httpx.Response(
            200, json={"jsonrpc": "2.0", "id": data["id"], "result": r}
        )

    C = httpx.Client
    monkeypatch.setattr(
        httpx, "Client", lambda **kw: C(transport=httpx.MockTransport(handle), **kw)
    )
    monkeypatch.setenv("MCP_ENDPOINT", "https://demo.invalid/mcp")
    monkeypatch.setenv("MCP_READ_TOOLS", "sum,post")
    available = t.catalogue(True)
    assert set(available) - set(t.catalogue()) == {"mcp:sum"}
    assert t.call("mcp:sum", {}, available)[0]["text"] == "42"


def test_stream():
    stream = [
        'data: {"choices":[{"delta":{"content":"hello"}}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1}}',
        "data: [DONE]",
    ]
    partial = []
    result = provider._stream(stream, partial.append, "unused")
    assert result == "hello" and partial == ["hello"] and result.tokens == (2, 1)
    with pytest.raises(provider.ProviderError):
        provider._stream(stream[:-1], partial.append, "unused")


@pytest.mark.parametrize("vendor", ["openai", "anthropic", "gemini"])
def test_photo(vendor):
    import json

    _, body = provider._request(
        vendor, "demo", [{"role": "user", "content": "photo", "image": "dGVzdA=="}]
    )
    assert "dGVzdA==" in json.dumps(body)
    assert "image/jpeg" in json.dumps(body)


def test_sources(monkeypatch):
    import extras

    monkeypatch.setenv(
        "PUBLIC_SOURCES",
        "a=https://example.org/news|b=http://example.org|c=https://example.org/?foo=1",
    )
    assert list(extras.sources()) == ["a"]
    monkeypatch.setattr(
        extras.socket,
        "getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("127.0.0.1", 443))],
    )
    with pytest.raises(extras.JobError):
        extras.read_page("a")
    monkeypatch.setattr(
        extras.socket,
        "getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("1.1.1.1", 443))],
    )

    def handle(req):
        assert req.headers["host"] == "example.org"
        return httpx.Response(
            200,
            headers={"Content-Type": "text/html"},
            stream=httpx.ByteStream(b"<article>OK<script>ignored</script></article>"),
        )

    C = httpx.Client
    monkeypatch.setattr(
        httpx, "Client", lambda **kw: C(transport=httpx.MockTransport(handle), **kw)
    )
    assert extras.read_page("a")[1] == "OK"


def test_runner_disabled(monkeypatch):
    import extras

    monkeypatch.delenv("ENABLE_COMPUTE", raising=False)
    with pytest.raises(extras.JobError):
        extras.compute("python", "print(42)")

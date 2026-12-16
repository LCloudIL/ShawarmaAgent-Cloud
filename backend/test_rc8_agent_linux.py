"""RC8 tests: Autonomous Linux/Python/Shell/Files agent directly in normal chat."""

import base64
import importlib
import json
import os
import tempfile
from pathlib import Path

import pgserver
import pytest
import yaml
from fastapi.testclient import TestClient
from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def app_ctx(monkeypatch):
    with tempfile.TemporaryDirectory() as tmp:
        pg = pgserver.get_server(tmp, cleanup_mode="delete")
        try:
            url = pg.get_uri().replace("postgresql://", "postgresql+psycopg://", 1)
            totp_path = Path(tmp) / "owner_totp"
            seed = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
            totp_path.write_text(seed)
            monkeypatch.setenv("TOTP_FILE", str(totp_path))
            monkeypatch.setenv("DOMAIN", "localhost")
            monkeypatch.setenv("DATABASE_URL", url)
            monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6379/0")
            monkeypatch.setenv("APP_PASSWORD", "test-pass-rc8-12345")
            monkeypatch.setenv("SECRET_KEY", "rc8-test-secret-key-32-chars-minimum!")
            monkeypatch.setenv("AI_PROVIDER", "demo")
            monkeypatch.setenv("ENABLE_COMPUTE", "1")
            import main as m

            importlib.reload(m)
            m.app.dependency_overrides[m.owner] = lambda: "owner"
            with TestClient(m.app, base_url="https://localhost") as client:
                client.headers.update({"origin": "https://localhost"})
                yield m, client
            m.app.dependency_overrides.clear()
            m.db.dispose()
        finally:
            pg.cleanup()


def test_dockerfile_and_compute_yaml_rc8_packages():
    df = (ROOT / "runner/Dockerfile").read_text(encoding="utf-8")
    for pkg in ("numpy", "pandas", "matplotlib", "pillow", "scipy", "openpyxl", "pypdf", "tabulate"):
        assert pkg in df, f"Missing Python package {pkg} in runner/Dockerfile"
    for tool in ("bash", "nodejs", "jq", "ripgrep"):
        assert tool in df, f"Missing Linux utility {tool} in runner/Dockerfile"

    serve_src = (ROOT / "runner/serve.py").read_text(encoding="utf-8")
    assert '"MPLBACKEND": "Agg"' in serve_src
    assert '"MPLCONFIGDIR": "/tmp/mpl"' in serve_src

    cfg = yaml.safe_load((ROOT / "compute.yaml").read_text(encoding="utf-8"))
    runner = cfg["services"]["runner"]
    assert runner["runtime"] == "runsc"
    assert "network_mode" not in runner  # RC4: internal egress_net only
    assert runner["networks"] == ["egress_net"]
    assert runner["read_only"] is True


def test_autonomous_chat_python_and_files_roundtrip(app_ctx, monkeypatch):
    m, client = app_ctx
    import env_vars, lab

    cid = "rc8chat1"
    with m.db.begin() as c:
        c.execute(text("INSERT INTO chats(id, title) VALUES(:cid, 'RC8 Linux Chat')"), dict(cid=cid))

    # Check default GET /api/chat-tools -> auto enabled with Linux tools
    info = client.get(f"/api/chat-tools?chat_id={cid}")
    assert info.status_code == 200
    d = info.json()
    assert d["mode"] == "auto"
    assert d["enabled"] is True
    for tname in ("run_python", "run_shell", "run_js", "list_files", "read_file", "write_file"):
        assert tname in d["available_tools"]

    # Store an encrypted env var via API to verify secret redaction in agent tool output
    er = client.post("/api/env-vars", json={"key": "MY_SECRET_TOKEN", "value": "top-secret-rc8-value-999"})
    assert er.status_code == 200, er.text

    fake_png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    seen_payloads = []

    def fake_exchange(payload):
        seen_payloads.append(payload)
        assert payload.get("env", {}).get("MY_SECRET_TOKEN") == "top-secret-rc8-value-999"
        if payload["language"] == "python":
            return {
                "exit": 0,
                "duration_ms": 42,
                "output": "Sum=150; leaked=top-secret-rc8-value-999",
                "files": {"chart.png": base64.b64encode(fake_png).decode()},
            }
        return {
            "exit": 0,
            "duration_ms": 15,
            "output": "data.csv\nchart.png\n",
            "files": {},
        }

    monkeypatch.setattr(lab, "_exchange", fake_exchange)

    # Simulate LLM autonomous multi-step loop for a NORMAL chat message (no /tools prefix!)
    scripted = iter(
        [
            json.dumps({"tool": "write_file", "args": {"name": "data.csv", "content": "a,b\n1,50\n2,100\n"}}),
            json.dumps(
                {
                    "tool": "run_python",
                    "args": {
                        "code": "import pandas as pd; print('Sum=150')",
                        "outputs": ["chart.png"],
                    },
                }
            ),
            json.dumps({"tool": "run_shell", "args": {"command": "ls -1"}}),
            "Done! The sum is **150**, the chart is built:\n\n![chart.png](/api/lab/file/" + cid + "/chart.png)",
        ]
    )

    def fake_generate(db, chat_id, turns, **kw):
        return next(scripted)

    monkeypatch.setattr(m.models_ui, "generate", fake_generate)

    # Enqueue a completely normal Russian user message
    with m.db.begin() as c:
        c.execute(
            text("INSERT INTO jobs(id,chat_id,prompt) VALUES('rc8job1',:cid,'Calculate the sum in data.csv in Python and draw a chart')"),
            dict(cid=cid),
        )
    m.execute("rc8job1")

    with m.db.connect() as c:
        job = c.execute(text("SELECT status, result, tool_events FROM jobs WHERE id='rc8job1'")).one()
        logs = c.execute(text("SELECT step, name, ok FROM tool_log WHERE job_id='rc8job1' ORDER BY step")).all()

    assert job.status == "done"
    assert "150" in job.result
    assert f"/api/lab/file/{cid}/chart.png" in job.result
    assert [(r.step, r.name, bool(r.ok)) for r in logs] == [
        (1, "write_file", True),
        (2, "run_python", True),
        (3, "run_shell", True),
    ]
    # Verify secret was redacted from tool event previews
    ev_str = json.dumps(job.tool_events, ensure_ascii=False)
    assert "top-secret-rc8-value-999" not in ev_str
    assert "[redacted]" in ev_str
    assert len(seen_payloads) == 2

    # Verify the created chart.png is downloadable/renderable via /api/lab/file/{cid}/{name}
    dl = client.get(f"/api/lab/file/{cid}/chart.png")
    assert dl.status_code == 200
    assert dl.content == fake_png
    assert dl.headers["content-type"] == "image/png"
    assert dl.headers["x-content-type-options"] == "nosniff"

    # Verify file listing & reading via agent helpers
    listed = lab.agent_list_files(m.db, cid)
    assert {f["name"] for f in listed["files"]} == {"data.csv", "chart.png"}
    assert "1,50" in lab.agent_read_file(m.db, cid, "data.csv")["content"]


def test_chat_tools_toggle_off_and_single_turn_plain_reply(app_ctx, monkeypatch):
    m, client = app_ctx
    cid = "rc8chat2"
    with m.db.begin() as c:
        c.execute(text("INSERT INTO chats(id, title) VALUES(:cid, 'Plain Chat')"), dict(cid=cid))

    # 1. Plain conversational reply takes ONLY 1 model call even when auto tools are on
    calls = []

    def plain_generate(db, chat_id, turns, **kw):
        calls.append(turns)
        return "Hi! Everything is great, how can I help?"

    monkeypatch.setattr(m.models_ui, "generate", plain_generate)
    with m.db.begin() as c:
        c.execute(
            text("INSERT INTO jobs(id,chat_id,prompt) VALUES('rc8plain1',:cid,'Hi, how are you?')"),
            dict(cid=cid),
        )
    m.execute("rc8plain1")
    assert len(calls) == 1
    assert any("run_python" in t["content"] for t in calls[0] if t["role"] == "system")

    # 2. Switch chat tools OFF via API -> no tool system prompt injected
    res = client.put("/api/chat-tools", json={"chat_id": cid, "mode": "off"})
    assert res.status_code == 200
    assert client.get(f"/api/chat-tools?chat_id={cid}").json()["enabled"] is False

    calls.clear()
    with m.db.begin() as c:
        c.execute(
            text("INSERT INTO jobs(id,chat_id,prompt) VALUES('rc8plain2',:cid,'Just answer')"),
            dict(cid=cid),
        )
    m.execute("rc8plain2")
    assert len(calls) == 1
    assert not any("run_python" in t["content"] for t in calls[0] if t["role"] == "system")

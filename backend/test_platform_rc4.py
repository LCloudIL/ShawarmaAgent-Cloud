"""RC4 platform: permissions, internet/egress, packages, tasks, health.

Disposable local PostgreSQL via pgserver (same pattern as test_teams.py),
tmp dirs for the file IPC spool / egress policy / runner home.
"""

import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

import pgserver
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

import backup_center
import notify
import platform_rc4 as p


@pytest.fixture(scope="module")
def db():
    with tempfile.TemporaryDirectory() as tmp:
        pg = pgserver.get_server(tmp, cleanup_mode="delete")
        try:
            engine = create_engine(
                pg.get_uri().replace("postgresql://", "postgresql+psycopg://", 1)
            )
            with engine.begin() as c:
                c.exec_driver_sql("CREATE TABLE chats(id text primary key, title text)")
                p.init(c)
                p.init(c)  # idempotent
                backup_center.init(c)
            yield engine
            engine.dispose()
        finally:
            pg.cleanup()


@pytest.fixture()
def ctx(db, monkeypatch, tmp_path):
    ipc = tmp_path / "ipc-runtime"
    policy = tmp_path / "policy" / "policy.json"
    egress_log = tmp_path / "policy" / "egress.log"
    home = tmp_path / "agent-home"
    spool = tmp_path / "ipc"
    for path in (ipc, policy.parent, home, spool):
        path.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("RUNTIME_IPC", str(ipc))
    monkeypatch.setenv("EGRESS_POLICY", str(policy))
    monkeypatch.setenv("EGRESS_LOG", str(egress_log))
    monkeypatch.setenv("RUNNER_HOME", str(home))
    monkeypatch.setenv("RUNNER_SPOOL", str(spool))
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("APP_VERSION", raising=False)
    with db.begin() as c:
        c.exec_driver_sql(
            "TRUNCATE permission_rules, permission_grants, approval_requests,"
            " permission_events, runtime_settings, runtime_tasks,"
            " backup_checks, platform_alerts, backup_snapshots, chats"
        )
        c.exec_driver_sql("INSERT INTO chats VALUES('c1','Chat'),('c2','Other')")
    app = FastAPI()

    def owner():
        raise HTTPException(401)

    p.install(app, db, owner)
    client = TestClient(app)
    assert client.get("/api/platform/health").status_code == 401  # owner-only
    app.dependency_overrides[owner] = lambda: True
    yield {
        "db": db,
        "api": client,
        "ipc": ipc,
        "policy": policy,
        "egress_log": egress_log,
        "home": home,
        "spool": spool,
        "tmp": tmp_path,
    }
    client.close()


def sql(ctx, statement, **params):
    with ctx["db"].begin() as c:
        return c.execute(text(statement), params)


def cmd_files(ctx):
    return sorted(
        (ctx["ipc"] / "cmd").glob("*.json"), key=lambda f: f.stat().st_mtime_ns
    )


def read_cmds(ctx):
    return [json.loads(f.read_text()) for f in cmd_files(ctx)]


# ---------------------------------------------------------------------------
# permissions
# ---------------------------------------------------------------------------


def test_permissions_default_auto_and_journal(ctx):
    db = ctx["db"]
    assert p.check(db, "c1", "shell", "ls") == "allow"  # RC3 behaviour
    data = ctx["api"].get("/api/platform/permissions?chat_id=c1").json()
    assert data["effective"]["shell"] == "auto"
    assert data["global"]["shell"] is None
    events = ctx["api"].get("/api/platform/journal?limit=10").json()["events"]
    assert events and events[0]["decision"] == "allow"
    assert events[0]["tool"] == "shell"


def test_permissions_deny_and_chat_override(ctx):
    api, db = ctx["api"], ctx["db"]
    r = api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "shell", "decision": "deny"},
    )
    assert r.status_code == 200, r.text
    assert p.check(db, "c1", "shell") == "deny"
    assert p.check(db, "c2", "shell") == "deny"
    # Chat rule wins over global.
    api.put(
        "/api/platform/permissions",
        json={"chat_id": "c1", "tool": "shell", "decision": "auto"},
    )
    assert p.check(db, "c1", "shell") == "allow"
    assert p.check(db, "c2", "shell") == "deny"
    data = api.get("/api/platform/permissions?chat_id=c1").json()
    assert data["global"]["shell"] == "deny"
    assert data["chat"]["shell"] == "auto"
    assert data["effective"]["shell"] == "auto"
    # Reset chat rule -> global deny applies again; reset global -> auto.
    api.put(
        "/api/platform/permissions",
        json={"chat_id": "c1", "tool": "shell", "decision": None},
    )
    assert p.check(db, "c1", "shell") == "deny"
    api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "shell", "decision": None},
    )
    assert p.check(db, "c1", "shell") == "allow"
    assert api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "nope", "decision": "deny"},
    ).status_code == 422


def test_approval_once_grant_consumed(ctx):
    api, db = ctx["api"], ctx["db"]
    api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "python", "decision": "approval"},
    )
    assert p.check(db, "c1", "python", "run code") == "approval"
    aid = p.request_approval(db, "c1", "python", "run code")
    assert p.request_approval(db, "c1", "python", "run code") == aid  # dedup
    pending = api.get("/api/platform/approvals?state=pending").json()["approvals"]
    assert [a["id"] for a in pending] == [aid]
    r = api.post(
        f"/api/platform/approvals/{aid}/decide",
        json={"decision": "approved", "scope": "once"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["grant_id"]
    assert p.check(db, "c1", "python", "run code") == "allow"
    assert p.check(db, "c1", "python", "run code") == "approval"  # consumed
    # Deciding twice is a conflict.
    assert api.post(
        f"/api/platform/approvals/{aid}/decide",
        json={"decision": "approved", "scope": "once"},
    ).status_code == 409


def test_approval_session_grant_and_revoke(ctx):
    api, db = ctx["api"], ctx["db"]
    api.put(
        "/api/platform/permissions",
        json={"chat_id": "c1", "tool": "mcp", "decision": "approval"},
    )
    aid = p.request_approval(db, "c1", "mcp", "call tool")
    result = p.decide(db, aid, "approved", "session")
    assert p.check(db, "c1", "mcp") == "allow"
    assert p.check(db, "c1", "mcp") == "allow"  # session not consumed
    grants = api.get("/api/platform/permissions?chat_id=c1").json()["grants"]
    assert grants and grants[0]["id"] == result["grant_id"]
    assert api.delete(f"/api/platform/grants/{result['grant_id']}").status_code == 200
    assert p.check(db, "c1", "mcp") == "approval"


def test_expired_approval_cannot_be_decided(ctx):
    api, db = ctx["api"], ctx["db"]
    aid = p.request_approval(db, "c1", "browser", "open site")
    sql(
        ctx,
        "UPDATE approval_requests SET expires_at=now()-interval '1 minute' WHERE id=:id",
        id=aid,
    )
    with pytest.raises(ValueError):
        p.decide(db, aid, "approved", "once")
    assert api.post(
        f"/api/platform/approvals/{aid}/decide",
        json={"decision": "approved", "scope": "once"},
    ).status_code == 409
    expired = api.get("/api/platform/approvals?state=expired").json()["approvals"]
    assert [a["id"] for a in expired] == [aid]
    assert api.post(
        "/api/platform/approvals/nope/decide",
        json={"decision": "rejected", "scope": "once"},
    ).status_code == 404


# ---------------------------------------------------------------------------
# internet + egress
# ---------------------------------------------------------------------------


def test_internet_default_off_and_inherit(ctx):
    api, db = ctx["api"], ctx["db"]
    assert p.effective_internet_mode(db, "c1") == "off"
    data = api.get("/api/platform/internet?chat_id=c1").json()
    assert data["global_mode"] == "off"
    assert data["chat_mode"] is None
    assert data["effective_mode"] == "off"
    api.put("/api/platform/internet", json={"chat_id": None, "mode": "packages"})
    assert p.effective_internet_mode(db, "c1") == "packages"  # inherited
    api.put("/api/platform/internet", json={"chat_id": "c1", "mode": "full"})
    assert p.effective_internet_mode(db, "c1") == "full"
    assert p.effective_internet_mode(db, "c2") == "packages"
    api.put("/api/platform/internet", json={"chat_id": "c1", "mode": None})
    assert p.effective_internet_mode(db, "c1") == "packages"  # back to inherit
    api.put("/api/platform/internet", json={"chat_id": None, "mode": None})
    assert p.effective_internet_mode(db, "c1") == "off"


def test_egress_token_policy_file(ctx):
    db = ctx["db"]
    assert p.issue_egress_token(db, "c1", "off") is None
    assert p.issue_egress_token(db, "c1", "approval") is None
    # Seed an expired entry: it must be pruned on issue.
    ctx["policy"].write_text(
        json.dumps({"deadbeef": {"mode": "full", "chat_id": "x", "exp": 1}})
    )
    token = p.issue_egress_token(db, "c1", "packages", ttl=600)
    assert token
    policy = json.loads(ctx["policy"].read_text())
    assert "deadbeef" not in policy
    digest = hashlib.sha256(token.encode()).hexdigest()
    assert policy[digest]["mode"] == "packages"
    assert policy[digest]["chat_id"] == "c1"
    assert policy[digest]["exp"] > time.time()
    assert token not in ctx["policy"].read_text()  # only the hash is stored
    env = p.proxy_env(token)
    assert env["http_proxy"] == f"http://agent:{token}@egress:8080"
    assert env["NO_PROXY"] == "localhost,127.0.0.1"


def test_egress_log_tail(ctx):
    ctx["egress_log"].write_text(
        '{"host":"pypi.org","mode":"packages"}\nnot json\n{"host":"example.com"}\n'
    )
    data = ctx["api"].get("/api/platform/egress-log?limit=2").json()
    assert data["exists"] is True
    assert data["entries"][-1] == {"host": "example.com"}
    assert data["entries"][0] == {"raw": "not json"}


# ---------------------------------------------------------------------------
# packages
# ---------------------------------------------------------------------------


def test_packages_list_and_reset_path_safety(ctx):
    home = ctx["home"]
    dist = home / ".local/lib/python3.12/site-packages/requests-2.32.0.dist-info"
    dist.mkdir(parents=True)
    (dist / "METADATA").write_text("Name: requests")
    npm_pkg = home / ".npm-global/lib/node_modules/typescript"
    npm_pkg.mkdir(parents=True)
    (npm_pkg / "package.json").write_text(json.dumps({"version": "5.0.0"}))
    (home / ".cache").mkdir()
    (home / ".cache" / "junk").write_text("x" * 100)
    outside = ctx["tmp"] / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep")
    # A symlink inside .local pointing outside must not be followed.
    os.symlink(outside, home / ".local" / "escape")

    data = ctx["api"].get("/api/platform/packages").json()
    assert data["pip"] == [{"name": "requests", "version": "2.32.0"}]
    assert data["npm"] == [{"name": "typescript", "version": "5.0.0"}]
    assert data["home_bytes"] > 0
    assert data["quota_mb"] == 2048

    r = ctx["api"].post("/api/platform/packages/reset")
    assert r.status_code == 200, r.text
    assert set(r.json()["removed"]) == {".local", ".npm-global", ".cache"}
    assert not (home / ".local").exists()
    assert (outside / "keep.txt").read_text() == "keep"  # untouched

    # .local itself as a symlink: link removed, target preserved.
    os.symlink(outside, home / ".local")
    r = ctx["api"].post("/api/platform/packages/reset")
    assert r.status_code == 200
    assert not (home / ".local").exists()
    assert (outside / "keep.txt").exists()


def test_package_install_creates_task_without_user_env(ctx, monkeypatch):
    monkeypatch.setenv("MY_SECRET_TOKEN", "should-not-leak")
    api = ctx["api"]
    assert api.post(
        "/api/platform/packages/install",
        json={"chat_id": "c1", "ecosystem": "pip", "packages": ["bad;rm -rf /"]},
    ).status_code == 422
    r = api.post(
        "/api/platform/packages/install",
        json={"chat_id": "c1", "ecosystem": "pip", "packages": ["requests==2.32.0"]},
    )
    assert r.status_code == 201, r.text
    task = r.json()["task"]
    assert task["kind"] == "package"
    assert task["command"] == "pip install --user requests==2.32.0"
    cmds = read_cmds(ctx)
    assert len(cmds) == 1
    assert cmds[0]["action"] == "start"
    assert cmds[0]["task_id"] == task["id"]
    assert "should-not-leak" not in json.dumps(cmds[0])
    assert set(cmds[0]["env"]) <= {
        "http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY",
        "NO_PROXY", "no_proxy",
    }
    policy = json.loads(ctx["policy"].read_text())
    assert list(policy.values())[0]["mode"] == "packages"


# ---------------------------------------------------------------------------
# tasks
# ---------------------------------------------------------------------------


def test_task_create_cancel_and_log(ctx):
    api = ctx["api"]
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "name": "job", "command": "sleep 5"},
    )
    assert r.status_code == 201, r.text
    task = r.json()["task"]
    assert task["status"] == "queued"
    cmds = read_cmds(ctx)
    assert cmds[0]["action"] == "start"
    assert cmds[0]["command"] == "sleep 5"
    assert cmds[0]["env"] == {}  # internet off by default: no proxy

    log_path = ctx["ipc"] / "logs" / f"{task['id']}.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text("hello\n")
    data = api.get(f"/api/platform/tasks/{task['id']}/log").json()
    assert data["data"] == "hello\n"
    assert data["next_offset"] == 6
    with open(log_path, "a") as f:
        f.write("world\n")
    data = api.get(f"/api/platform/tasks/{task['id']}/log?offset=6").json()
    assert data["data"] == "world\n"
    assert data["next_offset"] == 12

    r = api.post(f"/api/platform/tasks/{task['id']}/cancel")
    assert r.status_code == 200
    assert r.json()["task"]["status"] == "stopped"
    actions = [c["action"] for c in read_cmds(ctx)]
    assert actions == ["start", "cancel"]
    tasks = api.get("/api/platform/tasks?chat_id=c1").json()["tasks"]
    assert tasks[0]["status"] == "stopped"
    # A lagging sandbox state must not flip user-stopped back to exited.
    state_dir = ctx["ipc"] / "state"
    state_dir.mkdir(parents=True, exist_ok=True)
    (state_dir / f"{task['id']}.json").write_text(
        json.dumps({"status": "exited", "exit_code": -15})
    )
    tasks = api.get("/api/platform/tasks?chat_id=c1").json()["tasks"]
    assert tasks[0]["status"] == "stopped"
    assert tasks[0]["exit_code"] == -15


def test_task_terminal_input_resize_retry(ctx):
    api = ctx["api"]
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "terminal", "command": "bash",
              "cols": 100, "rows": 30},
    )
    task = r.json()["task"]
    assert read_cmds(ctx)[0]["cols"] == 100
    assert api.post(
        f"/api/platform/tasks/{task['id']}/input", json={"data": "ls\n"}
    ).status_code == 200
    assert api.post(
        f"/api/platform/tasks/{task['id']}/resize", json={"cols": 120, "rows": 40}
    ).status_code == 200
    cmds = read_cmds(ctx)
    assert [c["action"] for c in cmds] == ["start", "input", "resize"]
    assert cmds[1]["data"] == "ls\n"
    assert cmds[2]["cols"] == 120
    r = api.post(f"/api/platform/tasks/{task['id']}/retry")
    assert r.status_code == 201
    assert r.json()["task"]["id"] != task["id"]
    assert r.json()["task"]["command"] == "bash"


def test_task_permission_deny_and_approval_flow(ctx):
    api = ctx["api"]
    api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "long_tasks", "decision": "deny"},
    )
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "sleep 1"},
    )
    assert r.status_code == 403
    api.put(
        "/api/platform/permissions",
        json={"chat_id": None, "tool": "long_tasks", "decision": "approval"},
    )
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "sleep 1"},
    )
    assert r.status_code == 409, r.text
    approval_id = r.json()["detail"]["approval_id"]
    api.post(
        f"/api/platform/approvals/{approval_id}/decide",
        json={"decision": "approved", "scope": "once"},
    )
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "sleep 1"},
    )
    assert r.status_code == 201, r.text


def test_task_internet_modes(ctx):
    api = ctx["api"]
    # approval mode: first attempt asks, approved once -> full token env
    api.put("/api/platform/internet", json={"chat_id": "c1", "mode": "approval"})
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "curl example.com"},
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["tool"] == "internet"
    api.post(
        f"/api/platform/approvals/{r.json()['detail']['approval_id']}/decide",
        json={"decision": "approved", "scope": "once"},
    )
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "curl example.com"},
    )
    assert r.status_code == 201, r.text
    start = [c for c in read_cmds(ctx) if c["action"] == "start"][-1]
    assert start["env"]["http_proxy"].startswith("http://agent:")
    assert start["env"]["http_proxy"].endswith("@egress:8080")
    policy = json.loads(ctx["policy"].read_text())
    assert list(policy.values())[0]["mode"] == "full"


def test_task_state_sync_notify_and_interrupted(ctx, monkeypatch):
    api = ctx["api"]
    events = []
    monkeypatch.setattr(
        notify, "deliver_event",
        lambda db, chat_id, event: events.append((chat_id, event)),
        raising=False,
    )
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "service", "name": "svc", "command": "run.sh"},
    )
    task = r.json()["task"]
    assert task["restart_policy"] == "on-failure"  # service default
    state_dir = ctx["ipc"] / "state"
    state_dir.mkdir(parents=True, exist_ok=True)
    (state_dir / f"{task['id']}.json").write_text(json.dumps(
        {"status": "failed", "exit_code": 3, "restarts": 2,
         "started_at": time.time() - 10, "finished_at": time.time()}
    ))
    tasks = api.get("/api/platform/tasks?chat_id=c1").json()["tasks"]
    assert tasks[0]["status"] == "failed"
    assert tasks[0]["exit_code"] == 3
    assert tasks[0]["restarts"] == 2
    assert events and events[0][1] == "service_down"
    # No duplicate notification on the next sync.
    api.get("/api/platform/tasks?chat_id=c1")
    assert len(events) == 1

    # Running with no state file for >60s -> interrupted.
    r = api.post(
        "/api/platform/tasks",
        json={"chat_id": "c1", "kind": "long", "command": "sleep 99"},
    )
    old = r.json()["task"]["id"]
    sql(
        ctx,
        """UPDATE runtime_tasks SET status='running',
           started_at=now()-interval '5 minutes' WHERE id=:id""",
        id=old,
    )
    tasks = api.get("/api/platform/tasks?chat_id=c1").json()["tasks"]
    by_id = {t["id"]: t for t in tasks}
    assert by_id[old]["status"] == "interrupted"


# ---------------------------------------------------------------------------
# health / backup / update
# ---------------------------------------------------------------------------


def test_health_structure_and_alert_transition(ctx, monkeypatch):
    api = ctx["api"]
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:1/0")
    health = api.get("/api/platform/health").json()
    assert health["version"] == "2.0.0-rc.5-public"
    assert isinstance(health["uptime_seconds"], int)
    assert set(health["components"]) == {
        "db", "redis", "disk", "runner_spool", "sandbox", "egress_policy",
    }
    for component in health["components"].values():
        assert isinstance(component["ok"], bool)
        assert "detail" in component
    assert health["components"]["db"]["ok"] is True
    assert health["components"]["redis"]["ok"] is False  # nothing on port 1
    assert health["ok"] is False
    alerts = api.get("/api/platform/alerts").json()["alerts"]
    assert len(alerts) == 1 and alerts[0]["ok"] is False
    api.get("/api/platform/health")  # same state: no duplicate alert
    assert len(api.get("/api/platform/alerts").json()["alerts"]) == 1


def test_backup_verify_and_checks(ctx):
    api = ctx["api"]
    r = api.post("/api/platform/backup-verify")  # body optional
    assert r.json()["state"] == "empty"
    payload = json.dumps({"format": "shawarma-rc6-backup", "chats": []})
    raw = payload.encode()
    sql(
        ctx,
        """INSERT INTO backup_snapshots(id,label,categories,size_bytes,sha256,payload_json)
           VALUES('b1','snap','[]'::jsonb,:size,:sha,:payload)""",
        size=len(raw),
        sha=hashlib.sha256(raw).hexdigest(),
        payload=payload,
    )
    r = api.post("/api/platform/backup-verify", json={"backup_id": "b1"})
    assert r.json()["state"] == "ok", r.text
    sql(ctx, "UPDATE backup_snapshots SET sha256='broken' WHERE id='b1'")
    r = api.post("/api/platform/backup-verify", json={"backup_id": "b1"})
    assert r.json()["state"] == "failed"
    checks = api.get("/api/platform/backup-checks").json()["checks"]
    assert [c["state"] for c in checks] == ["failed", "ok", "empty"]


def test_update_info_and_pre_update(ctx, monkeypatch):
    api = ctx["api"]
    info = api.get("/api/platform/update-info").json()
    assert info["version"] == "2.0.0-rc.5-public"
    assert info["update_instructions"]
    assert info["rollback_instructions"]
    monkeypatch.setattr(
        backup_center, "_export_categories",
        lambda c, categories: {"format": "shawarma-rc6-backup", "categories": categories},
    )
    r = api.post("/api/platform/pre-update")
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["ok"] is True
    assert data["backup"]["backup_id"]
    assert "components" in data["health"]
    # The created snapshot verifies cleanly.
    verify = api.post(
        "/api/platform/backup-verify",
        json={"backup_id": data["backup"]["backup_id"]},
    ).json()
    assert verify["state"] == "ok"

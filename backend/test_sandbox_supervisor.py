"""RC4 sandbox supervisor: file IPC, lifecycle, restart, terminal, logs."""

import importlib.util
import itertools
import json
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("sandbox_serve", ROOT / "sandbox" / "serve.py")
sandbox = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sandbox)

_counter = itertools.count(1)


def task_id() -> str:
    return f"{next(_counter):032x}"


@pytest.fixture()
def sup(tmp_path):
    ipc = tmp_path / "ipc"
    home = tmp_path / "home"
    home.mkdir()
    supervisor = sandbox.Supervisor(
        str(ipc),
        str(home),
        poll_interval=0.02,
        heartbeat_interval=0.2,
        cancel_grace=0.5,
        backoffs=(0.05, 0.1, 0.2),
    )
    supervisor.start()
    yield {"sup": supervisor, "ipc": ipc, "home": home}
    supervisor.stop()


def send(sup, cmd: dict):
    cmd_dir = sup["ipc"] / "cmd"
    cmd_dir.mkdir(parents=True, exist_ok=True)
    name = f"{time.time_ns():x}.json"
    tmp = cmd_dir / (name + ".tmp")
    tmp.write_text(json.dumps(cmd), encoding="utf-8")
    tmp.replace(cmd_dir / name)


def state(sup, tid):
    path = sup["ipc"] / "state" / f"{tid}.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return None


def wait_for(predicate, timeout=10.0, description="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.03)
    raise AssertionError(f"timed out waiting for {description}")


def wait_status(sup, tid, statuses, timeout=10.0):
    def check():
        current = state(sup, tid)
        return current if current and current["status"] in statuses else None

    return wait_for(check, timeout, f"status {statuses} for {tid}")


def log_text(sup, tid):
    path = sup["ipc"] / "logs" / f"{tid}.log"
    return path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""


def wait_log(sup, tid, needle, timeout=10.0):
    return wait_for(lambda: needle in log_text(sup, tid) or None, timeout, f"log {needle!r}")


# ---------------------------------------------------------------------------

def test_start_echo_exits_and_logs(sup):
    tid = task_id()
    send(sup, {"action": "start", "task_id": tid, "kind": "long", "command": "echo hello-sandbox"})
    final = wait_status(sup, tid, {"exited"})
    assert final["exit_code"] == 0
    assert final["kind"] == "long"
    assert final["pid"] is None
    assert final["started_at"] and final["finished_at"] >= final["started_at"]
    assert final["restarts"] == 0
    assert final["heartbeat"] > 0
    wait_log(sup, tid, "hello-sandbox")
    # Processed command file is deleted.
    assert list((sup["ipc"] / "cmd").glob("*.json")) == []


def test_failed_command_status(sup):
    tid = task_id()
    send(sup, {"action": "start", "task_id": tid, "command": "echo oops >&2; exit 7"})
    final = wait_status(sup, tid, {"failed"})
    assert final["exit_code"] == 7
    wait_log(sup, tid, "oops")


def test_invalid_task_id_never_executes(sup):
    marker = sup["home"] / "pwned"
    for bad in ("xyz", "", "A" * 32, "../" + "a" * 29, None):
        send(sup, {"action": "start", "task_id": bad, "command": f"touch {marker}"})
    time.sleep(0.5)
    assert not marker.exists()
    assert list((sup["ipc"] / "cmd").glob("*.json")) == []


def test_cancel_sleep(sup):
    tid = task_id()
    send(sup, {"action": "start", "task_id": tid, "kind": "long", "command": "echo started; sleep 30"})
    running = wait_status(sup, tid, {"running"})
    assert running["pid"]
    wait_log(sup, tid, "started")
    send(sup, {"action": "cancel", "task_id": tid})
    final = wait_status(sup, tid, {"stopped"})
    assert final["pid"] is None


def test_service_restart_on_failure_counts_and_stop(sup):
    tid = task_id()
    send(
        sup,
        {
            "action": "start",
            "task_id": tid,
            "kind": "service",
            "restart_policy": "on-failure",
            "command": "echo attempt; exit 3",
        },
    )
    wait_for(
        lambda: (state(sup, tid) or {}).get("restarts", 0) >= 2 or None,
        description="restarts >= 2",
    )
    send(sup, {"action": "stop", "task_id": tid})
    final = wait_status(sup, tid, {"stopped"})
    restarts = final["restarts"]
    assert restarts >= 2
    assert log_text(sup, tid).count("attempt") >= 3
    time.sleep(0.5)
    assert state(sup, tid)["restarts"] == restarts
    assert state(sup, tid)["status"] == "stopped"


def test_service_restart_always_and_never(sup):
    tid = task_id()
    send(
        sup,
        {
            "action": "start",
            "task_id": tid,
            "kind": "service",
            "restart_policy": "always",
            "command": "exit 0",
        },
    )
    wait_for(lambda: (state(sup, tid) or {}).get("restarts", 0) >= 1 or None, description="always restart")
    send(sup, {"action": "stop", "task_id": tid})
    wait_status(sup, tid, {"stopped"})

    tid2 = task_id()
    send(
        sup,
        {
            "action": "start",
            "task_id": tid2,
            "kind": "service",
            "restart_policy": "never",
            "command": "exit 5",
        },
    )
    final = wait_status(sup, tid2, {"failed"})
    assert final["restarts"] == 0


def test_terminal_input_and_resize(sup):
    tid = task_id()
    send(
        sup,
        {"action": "start", "task_id": tid, "kind": "terminal", "command": "cat", "cols": 100, "rows": 30},
    )
    wait_status(sup, tid, {"running"})
    send(sup, {"action": "resize", "task_id": tid, "cols": 120, "rows": 40})
    send(sup, {"action": "input", "task_id": tid, "data": "hello-terminal\n"})
    wait_log(sup, tid, "hello-terminal")
    send(sup, {"action": "cancel", "task_id": tid})
    wait_status(sup, tid, {"stopped"})


def test_long_task_stdin_input(sup):
    tid = task_id()
    send(sup, {"action": "start", "task_id": tid, "kind": "long", "command": "cat"})
    wait_status(sup, tid, {"running"})
    send(sup, {"action": "input", "task_id": tid, "data": "via-pipe\n"})
    wait_log(sup, tid, "via-pipe")
    send(sup, {"action": "cancel", "task_id": tid})
    wait_status(sup, tid, {"stopped"})


def test_env_filtering_and_proxy_passthrough(sup):
    tid = task_id()
    send(
        sup,
        {
            "action": "start",
            "task_id": tid,
            "command": 'echo "proxy=$http_proxy"; echo "ld=[$LD_PRELOAD]"; echo "home=$HOME"; echo "path=$PATH"',
            "env": {
                "http_proxy": "http://egress:8080",
                "HTTPS_PROXY": "http://egress:8080",
                "LD_PRELOAD": "/evil.so",
                "PATH": "/evil",
                "HOME": "/evil",
                "PYTHONPATH": "/evil",
                "MY_FLAG": "1",
            },
        },
    )
    wait_status(sup, tid, {"exited"})
    text = log_text(sup, tid)
    assert "proxy=http://egress:8080" in text
    assert "ld=[]" in text
    assert f"home={sup['home']}" in text
    assert ".local/bin" in text and ".npm-global/bin" in text
    assert "/evil" not in text
    # Env (with any proxy token) is not echoed into the state file.
    assert "egress:8080" not in (sup["ipc"] / "state" / f"{tid}.json").read_text(encoding="utf-8")


def test_cwd_is_home(sup):
    tid = task_id()
    send(sup, {"action": "start", "task_id": tid, "command": "pwd; echo data > made.txt"})
    wait_status(sup, tid, {"exited"})
    assert str(sup["home"]) in log_text(sup, tid)
    assert (sup["home"] / "made.txt").exists()


def test_max_tasks_limit(tmp_path):
    ipc, home = tmp_path / "ipc", tmp_path / "home"
    home.mkdir()
    supervisor = sandbox.Supervisor(
        str(ipc), str(home), max_tasks=1, poll_interval=0.02, heartbeat_interval=0.2, cancel_grace=0.5
    )
    supervisor.start()
    ctx = {"sup": supervisor, "ipc": ipc, "home": home}
    try:
        first, second = task_id(), task_id()
        send(ctx, {"action": "start", "task_id": first, "command": "sleep 30"})
        wait_status(ctx, first, {"running"})
        send(ctx, {"action": "start", "task_id": second, "command": "echo should-not-run"})
        rejected = wait_status(ctx, second, {"failed"})
        assert rejected["error"] == "max_tasks_exceeded"
        assert "should-not-run" not in log_text(ctx, second)
        send(ctx, {"action": "cancel", "task_id": first})
        wait_status(ctx, first, {"stopped"})
    finally:
        supervisor.stop()


def test_log_rotation(tmp_path):
    ipc, home = tmp_path / "ipc", tmp_path / "home"
    home.mkdir()
    supervisor = sandbox.Supervisor(
        str(ipc),
        str(home),
        poll_interval=0.02,
        heartbeat_interval=0.2,
        cancel_grace=0.5,
        log_max_bytes=2048,
    )
    supervisor.start()
    ctx = {"sup": supervisor, "ipc": ipc, "home": home}
    try:
        tid = task_id()
        send(
            ctx,
            {
                "action": "start",
                "task_id": tid,
                "command": "head -c 30000 /dev/zero | tr '\\0' y; echo done-marker",
            },
        )
        wait_status(ctx, tid, {"exited"})
        log = ipc / "logs" / f"{tid}.log"
        assert log.stat().st_size <= 2048
        assert (ipc / "logs" / f"{tid}.log.1").exists()
        assert not (ipc / "logs" / f"{tid}.log.4").exists()
        assert "done-marker" in log.read_text(encoding="utf-8", errors="replace")
    finally:
        supervisor.stop()


def test_ping_and_supervisor_heartbeat(sup):
    send(sup, {"action": "ping"})
    path = sup["ipc"] / "state" / "supervisor.json"
    wait_for(lambda: path.exists() or None, description="supervisor state")
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["heartbeat"] > 0
    assert data["max_tasks"] == 8


def test_stale_running_state_reconciled_on_start(tmp_path):
    ipc, home = tmp_path / "ipc", tmp_path / "home"
    (ipc / "state").mkdir(parents=True)
    home.mkdir()
    tid = task_id()
    (ipc / "state" / f"{tid}.json").write_text(
        json.dumps({"task_id": tid, "kind": "long", "status": "running", "pid": 4242}),
        encoding="utf-8",
    )
    supervisor = sandbox.Supervisor(str(ipc), str(home), poll_interval=0.02)
    supervisor.start()
    try:
        data = json.loads((ipc / "state" / f"{tid}.json").read_text(encoding="utf-8"))
        assert data["status"] == "failed"
        assert data["error"] == "supervisor_restarted"
        assert data["pid"] is None
    finally:
        supervisor.stop()


def test_filter_env_unit():
    env = sandbox.filter_env(
        {
            "http_proxy": "http://egress:8080",
            "NO_PROXY": "localhost",
            "LD_LIBRARY_PATH": "/evil",
            "DYLD_INSERT_LIBRARIES": "/evil",
            "NODE_OPTIONS": "--require=/evil",
            "BASH_ENV": "/evil",
            "lowercase": "nope",
            "GOOD_KEY": "yes",
            "BAD": "a\x00b",
        }
    )
    assert env == {"http_proxy": "http://egress:8080", "NO_PROXY": "localhost", "GOOD_KEY": "yes"}

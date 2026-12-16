"""Supervisor for long jobs, services and terminals inside the sandbox.

Stdlib only, PID-1 compatible (reaps adopted orphans, forwards SIGTERM to
task groups), and runnable locally for tests via ``SANDBOX_IPC`` /
``SANDBOX_HOME``.

File protocol (shared ``runtime_ipc`` volume)::

    <ipc>/cmd/<id>.json     commands, written atomically (tmp + rename)
    <ipc>/state/<task_id>.json
    <ipc>/state/supervisor.json   supervisor heartbeat (ping target)
    <ipc>/logs/<task_id>.log      append-only, rotated 2 MiB x 3

Command JSON::

    {"action": "start"|"input"|"resize"|"cancel"|"stop"|"ping",
     "task_id": "<32 lowercase hex>",          # mandatory, no exceptions
     "command": "shell string",                # start only
     "kind": "long"|"service"|"terminal",      # start only, default long
     "restart_policy": "never"|"on-failure"|"always",
     "env": {...}, "cols": 80, "rows": 24,
     "data": "terminal input"}                 # input only

The supervisor polls ``cmd/``, executes and deletes each processed file
(invalid files are deleted too, so a poison command cannot loop).
State files carry ``task_id, kind, status, exit_code, pid, started_at,
finished_at, restarts, heartbeat`` (epoch seconds) plus ``error``.
Commands and environment are never echoed into state or logs, so proxy
tokens passed via ``env`` do not leak into the IPC volume.

Processes run as ``/bin/sh -c <command>`` with cwd/HOME = SANDBOX_HOME,
a cleaned environment (same dangerous-key filter as the runner, plus
explicit proxy variables) and PATH including ``~/.local/bin`` and
``~/.npm-global/bin`` so user-installed packages persist in the home
volume.  When the supervisor is root (container), tasks run as uid
10002 / gid 10001; locally they run as the current user.
"""

from __future__ import annotations

import errno
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time

try:
    import fcntl
    import pty
    import struct
    import termios
except ImportError:  # non-POSIX fallback: pipes only
    fcntl = pty = struct = termios = None

TASK_ID = re.compile(r"[0-9a-f]{32}")
KINDS = frozenset({"long", "service", "terminal"})
RESTART_POLICIES = frozenset({"never", "on-failure", "always"})
ACTIONS = frozenset({"start", "input", "resize", "cancel", "stop", "ping"})

DEFAULT_BACKOFFS = (1.0, 2.0, 5.0, 10.0, 30.0)
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUPS = 3
MAX_COMMAND_BYTES = 64 * 1024
MAX_INPUT_BYTES = 64 * 1024

_PROXY_KEYS = frozenset(
    {
        "http_proxy", "https_proxy", "all_proxy", "no_proxy",
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
    }
)
_BLOCKED_ENV = frozenset(
    {"PATH", "HOME", "LANG", "USER", "LOGNAME", "SHELL", "PWD", "TMPDIR",
     "NODE_OPTIONS", "BASH_ENV", "ENV", "IFS", "ZDOTDIR", "TERMINFO"}
)
_BLOCKED_PREFIXES = ("LD_", "DYLD_", "PYTHON", "OMP_", "MKL_", "NUMEXPR_", "OPENBLAS_")


def filter_env(raw) -> dict:
    """Cleaned pass-through environment (mirrors runner/serve.py rules).

    Uppercase names only, except the conventional proxy variables which
    tools also read in lowercase.  Loader/interpreter injection keys and
    identity keys (PATH/HOME/...) are dropped; the supervisor sets those.
    """
    env = {}
    if not isinstance(raw, dict):
        return env
    for key, value in list(raw.items())[:100]:
        if not isinstance(key, str) or not isinstance(value, str):
            continue
        if len(value) > 8192 or "\x00" in value:
            continue
        if key in _PROXY_KEYS:
            env[key] = value
            continue
        if (
            re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", key)
            and key not in _BLOCKED_ENV
            and not key.startswith(_BLOCKED_PREFIXES)
        ):
            env[key] = value
    return env


def _clamp_int(value, default, low, high):
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


class RotatingLog:
    """Append-only byte log, rotated at ``max_bytes`` keeping 3 backups."""

    def __init__(self, path: str, max_bytes: int = LOG_MAX_BYTES, backups: int = LOG_BACKUPS):
        self.path = path
        self.max_bytes = max_bytes
        self.backups = backups
        self._lock = threading.Lock()

    def _rotate(self):
        for idx in range(self.backups, 0, -1):
            src = self.path if idx == 1 else f"{self.path}.{idx - 1}"
            try:
                os.replace(src, f"{self.path}.{idx}")
            except OSError:
                pass

    def write(self, data: bytes):
        if not data:
            return
        with self._lock:
            try:
                os.makedirs(os.path.dirname(self.path), exist_ok=True)
                if len(data) > self.max_bytes:
                    data = data[-self.max_bytes:]  # keep the tail
                try:
                    size = os.path.getsize(self.path)
                except OSError:
                    size = 0
                if size and size + len(data) > self.max_bytes:
                    self._rotate()
                fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o640)
                try:
                    os.write(fd, data)
                    if os.getuid() == 0:
                        try:
                            os.fchown(fd, 0, 10001)
                        except OSError:
                            pass
                finally:
                    os.close(fd)
            except OSError:
                pass  # logging must not kill the task reader


class Task:
    def __init__(self, task_id, kind, command, restart_policy, env, cols, rows):
        self.task_id = task_id
        self.kind = kind
        self.command = command
        self.restart_policy = restart_policy
        self.env = env
        self.cols = cols
        self.rows = rows
        self.status = "running"
        self.exit_code = None
        self.pid = None
        self.started_at = None
        self.finished_at = None
        self.restarts = 0
        self.heartbeat = time.time()
        self.error = None
        # Runtime handles (not serialized).
        self.proc = None
        self.master_fd = None
        self.stdin = None
        self.reader = None
        self.intentional_stop = False
        self.kill_at = None        # monotonic deadline for SIGKILL
        self.restart_at = None     # monotonic deadline for next restart
        self.backoff_index = 0
        self.run_started_mono = None

    def state(self) -> dict:
        return {
            "task_id": self.task_id,
            "kind": self.kind,
            "status": self.status,
            "exit_code": self.exit_code,
            "pid": self.pid,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "restarts": self.restarts,
            "heartbeat": self.heartbeat,
            "restart_policy": self.restart_policy,
            "error": self.error,
        }

    @property
    def active(self) -> bool:
        return self.status == "running"


class Supervisor:
    def __init__(
        self,
        ipc: str,
        home: str,
        *,
        max_tasks: int = 8,
        poll_interval: float = 0.1,
        heartbeat_interval: float = 5.0,
        cancel_grace: float = 3.0,
        backoffs=DEFAULT_BACKOFFS,
        log_max_bytes: int = LOG_MAX_BYTES,
        run_uid: int | None = None,
        run_gid: int | None = None,
    ):
        self.ipc = ipc
        self.home = home
        self.cmd_dir = os.path.join(ipc, "cmd")
        self.state_dir = os.path.join(ipc, "state")
        self.logs_dir = os.path.join(ipc, "logs")
        self.max_tasks = max_tasks
        self.poll_interval = poll_interval
        self.heartbeat_interval = heartbeat_interval
        self.cancel_grace = cancel_grace
        self.backoffs = tuple(backoffs) or DEFAULT_BACKOFFS
        self.log_max_bytes = log_max_bytes
        if run_uid is None:
            run_uid = 10002 if os.getuid() == 0 else os.getuid()
        if run_gid is None:
            run_gid = 10001 if os.getuid() == 0 else os.getgid()
        self.run_uid = run_uid
        self.run_gid = run_gid
        self.tasks: dict[str, Task] = {}
        self._logs: dict[str, RotatingLog] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None
        self._last_heartbeat = 0.0

    # -- filesystem setup -------------------------------------------------
    def setup(self):
        for path in (self.cmd_dir, self.state_dir, self.logs_dir, self.home):
            os.makedirs(path, exist_ok=True)
        if os.getuid() == 0:
            # api/worker run as uid/gid 10001; tasks as 10002:10001.
            for path in (self.ipc, self.cmd_dir, self.state_dir, self.logs_dir):
                try:
                    os.chown(path, 0, 10001)
                    os.chmod(path, 0o2770)
                except OSError:
                    pass
            try:
                os.chown(self.home, self.run_uid, self.run_gid)
                os.chmod(self.home, 0o2770)
            except OSError:
                pass
            for sub in (".local/bin", ".npm-global/bin", ".cache"):
                path = os.path.join(self.home, sub)
                try:
                    os.makedirs(path, exist_ok=True)
                    os.chown(path, self.run_uid, self.run_gid)
                except OSError:
                    pass
        self._reconcile_stale_states()

    def _reconcile_stale_states(self):
        """After a supervisor restart, yesterday's "running" is a lie.

        Tasks do not survive the sandbox container, so any pre-existing
        running state not owned by this process is marked failed instead
        of leaving the UI polling a dead pid forever.
        """
        try:
            names = os.listdir(self.state_dir)
        except OSError:
            return
        for name in names:
            if not name.endswith(".json"):
                continue
            task_id = name[: -len(".json")]
            if not TASK_ID.fullmatch(task_id) or task_id in self.tasks:
                continue
            path = os.path.join(self.state_dir, name)
            try:
                with open(path, encoding="utf-8") as fh:
                    state = json.load(fh)
            except (OSError, ValueError):
                continue
            if isinstance(state, dict) and state.get("status") == "running":
                state.update(
                    status="failed",
                    pid=None,
                    finished_at=time.time(),
                    heartbeat=time.time(),
                    error="supervisor_restarted",
                )
                self._atomic_json(path, state)

    def _write_state(self, task: Task):
        task.heartbeat = time.time()
        self._atomic_json(os.path.join(self.state_dir, f"{task.task_id}.json"), task.state())

    def _write_supervisor_state(self):
        self._atomic_json(
            os.path.join(self.state_dir, "supervisor.json"),
            {
                "pid": os.getpid(),
                "heartbeat": time.time(),
                "tasks": sum(1 for t in self.tasks.values() if t.active),
                "max_tasks": self.max_tasks,
            },
        )

    @staticmethod
    def _atomic_json(path: str, payload: dict):
        tmp = f"{path}.{os.getpid()}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False)
                fh.flush()
                os.fsync(fh.fileno())
            if os.getuid() == 0:
                try:
                    os.chown(tmp, 0, 10001)
                    os.chmod(tmp, 0o640)
                except OSError:
                    pass
            os.replace(tmp, path)
        except OSError:
            try:
                os.unlink(tmp)
            except OSError:
                pass

    def _log(self, task_id: str) -> RotatingLog:
        log = self._logs.get(task_id)
        if log is None:
            log = RotatingLog(os.path.join(self.logs_dir, f"{task_id}.log"), self.log_max_bytes)
            self._logs[task_id] = log
        return log

    # -- command intake ---------------------------------------------------
    def poll_commands(self):
        try:
            names = sorted(os.listdir(self.cmd_dir))
        except OSError:
            return
        for name in names:
            if not name.endswith(".json") or name.startswith("."):
                continue
            path = os.path.join(self.cmd_dir, name)
            try:
                with open(path, "rb") as fh:
                    raw = fh.read(MAX_COMMAND_BYTES + MAX_INPUT_BYTES + 65536)
                cmd = json.loads(raw.decode("utf-8"))
            except (OSError, ValueError, UnicodeDecodeError):
                cmd = None
            finally:
                try:
                    os.unlink(path)
                except OSError:
                    pass
            if isinstance(cmd, dict):
                try:
                    self.handle_command(cmd)
                except Exception as exc:  # one bad command must not stop the loop
                    print(f"sandbox: command failed: {exc!r}", file=sys.stderr, flush=True)

    def handle_command(self, cmd: dict):
        action = cmd.get("action")
        if action not in ACTIONS:
            return
        task_id = cmd.get("task_id")
        if action == "ping" and not (isinstance(task_id, str) and TASK_ID.fullmatch(task_id)):
            self._write_supervisor_state()
            return
        # Nothing executes -- or is even tracked -- without a strict id.
        if not isinstance(task_id, str) or not TASK_ID.fullmatch(task_id):
            return
        with self._lock:
            if action == "start":
                self._start(cmd, task_id)
            elif action == "ping":
                task = self.tasks.get(task_id)
                if task is not None:
                    self._write_state(task)
                self._write_supervisor_state()
            elif action == "input":
                self._input(task_id, cmd.get("data"))
            elif action == "resize":
                self._resize(task_id, cmd.get("cols"), cmd.get("rows"))
            elif action in ("cancel", "stop"):
                self._stop_task(task_id)

    # -- task lifecycle ---------------------------------------------------
    def _start(self, cmd: dict, task_id: str):
        existing = self.tasks.get(task_id)
        if existing is not None and existing.active:
            return  # idempotent: a duplicate start never double-runs
        command = cmd.get("command")
        kind = cmd.get("kind", "long")
        policy = cmd.get("restart_policy", "never")
        if (
            not isinstance(command, str)
            or not command.strip()
            or len(command.encode("utf-8", "replace")) > MAX_COMMAND_BYTES
            or "\x00" in command
            or kind not in KINDS
            or policy not in RESTART_POLICIES
        ):
            task = Task(task_id, kind if kind in KINDS else "long", "", "never", {}, 80, 24)
            task.status = "failed"
            task.error = "invalid_command"
            task.finished_at = time.time()
            self.tasks[task_id] = task
            self._write_state(task)
            return
        if sum(1 for t in self.tasks.values() if t.active) >= self.max_tasks:
            task = Task(task_id, kind, command, policy, {}, 80, 24)
            task.status = "failed"
            task.error = "max_tasks_exceeded"
            task.finished_at = time.time()
            self.tasks[task_id] = task
            self._write_state(task)
            return
        task = Task(
            task_id,
            kind,
            command,
            policy if kind == "service" else "never",
            filter_env(cmd.get("env")),
            _clamp_int(cmd.get("cols"), 80, 1, 500),
            _clamp_int(cmd.get("rows"), 24, 1, 200),
        )
        self.tasks[task_id] = task
        self._spawn(task)

    def _task_env(self, task: Task) -> dict:
        env = dict(task.env)  # proxy vars etc. pass through from the command
        env.update(
            {
                "HOME": self.home,
                "PATH": os.pathsep.join(
                    [
                        os.path.join(self.home, ".local", "bin"),
                        os.path.join(self.home, ".npm-global", "bin"),
                        "/usr/local/bin",
                        "/usr/bin",
                        "/bin",
                    ]
                ),
                "USER": "agent",
                "LOGNAME": "agent",
                "SHELL": "/bin/sh",
                "LANG": "C.UTF-8",
                "TERM": "xterm-256color" if task.kind == "terminal" else "dumb",
                "TMPDIR": "/tmp",
                "PYTHONDONTWRITEBYTECODE": "1",
                "npm_config_prefix": os.path.join(self.home, ".npm-global"),
                "PIP_USER": "1",
            }
        )
        return env

    def _spawn(self, task: Task):
        task.intentional_stop = False
        task.kill_at = None
        task.restart_at = None
        task.error = None
        task.exit_code = None
        task.finished_at = None
        use_pty = task.kind == "terminal" and pty is not None
        kwargs = dict(
            cwd=self.home,
            env=self._task_env(task),
            start_new_session=True,
            close_fds=True,
            umask=0o002,
        )
        if os.getuid() == 0 and self.run_uid != 0:
            kwargs["user"] = self.run_uid
            kwargs["group"] = self.run_gid
            kwargs["extra_groups"] = ()
        master_fd = None
        try:
            if use_pty:
                master_fd, slave_fd = pty.openpty()
                self._set_winsize(master_fd, task.cols, task.rows)
                try:
                    proc = subprocess.Popen(
                        ["/bin/sh", "-c", task.command],
                        stdin=slave_fd,
                        stdout=slave_fd,
                        stderr=slave_fd,
                        **kwargs,
                    )
                finally:
                    os.close(slave_fd)
            else:
                proc = subprocess.Popen(
                    ["/bin/sh", "-c", task.command],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    **kwargs,
                )
        except OSError as exc:
            if master_fd is not None:
                os.close(master_fd)
            task.status = "failed"
            task.error = f"spawn_failed:{exc.errno or 'os'}"
            task.finished_at = time.time()
            task.pid = None
            self._write_state(task)
            return
        task.proc = proc
        task.pid = proc.pid
        task.master_fd = master_fd
        task.stdin = proc.stdin
        task.status = "running"
        task.started_at = time.time()
        task.run_started_mono = time.monotonic()
        self._write_state(task)
        reader = threading.Thread(target=self._reader, args=(task,), daemon=True)
        task.reader = reader
        reader.start()

    def _reader(self, task: Task):
        log = self._log(task.task_id)
        fd = task.master_fd if task.master_fd is not None else task.proc.stdout.fileno()
        while True:
            try:
                data = os.read(fd, 8192)
            except OSError as exc:
                if exc.errno == errno.EIO:  # pty slave closed: normal EOF
                    break
                break
            if not data:
                break
            log.write(data)

    def _input(self, task_id: str, data):
        task = self.tasks.get(task_id)
        if task is None or not task.active or not isinstance(data, str):
            return
        raw = data.encode("utf-8", "replace")[:MAX_INPUT_BYTES]
        try:
            if task.master_fd is not None:
                os.write(task.master_fd, raw)
            elif task.stdin is not None:
                task.stdin.write(raw)
                task.stdin.flush()
        except (OSError, ValueError):
            pass

    @staticmethod
    def _set_winsize(fd: int, cols: int, rows: int):
        if fcntl is None:
            return
        try:
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        except OSError:
            pass

    def _resize(self, task_id: str, cols, rows):
        task = self.tasks.get(task_id)
        if task is None:
            return
        task.cols = _clamp_int(cols, task.cols, 1, 500)
        task.rows = _clamp_int(rows, task.rows, 1, 200)
        if task.master_fd is not None:
            self._set_winsize(task.master_fd, task.cols, task.rows)

    def _signal_group(self, task: Task, sig: int):
        if task.pid is None:
            return
        try:
            os.killpg(task.pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                os.kill(task.pid, sig)
            except OSError:
                pass

    def _stop_task(self, task_id: str):
        task = self.tasks.get(task_id)
        if task is None:
            task = Task(task_id, "long", "", "never", {}, 80, 24)
            task.status = "stopped"
            task.finished_at = time.time()
            self.tasks[task_id] = task
            self._write_state(task)
            return
        if not task.active:
            return
        task.intentional_stop = True
        task.restart_at = None
        if task.proc is None or task.proc.poll() is not None:
            # In restart backoff, or already exited but not yet reaped by
            # the loop: finalize as stopped now.
            if task.proc is None:
                task.status = "stopped"
                task.finished_at = time.time()
                task.pid = None
                self._write_state(task)
            return
        self._signal_group(task, signal.SIGTERM)
        task.kill_at = time.monotonic() + self.cancel_grace

    # -- supervision loop -------------------------------------------------
    def _reap_orphans(self):
        """PID-1 duty: reap adopted children; record known task exits."""
        if os.getpid() != 1:
            return
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except (ChildProcessError, OSError):
                return
            if pid <= 0:
                return
            for task in self.tasks.values():
                if task.proc is not None and task.pid == pid and task.proc.returncode is None:
                    if os.WIFEXITED(status):
                        task.proc.returncode = os.WEXITSTATUS(status)
                    elif os.WIFSIGNALED(status):
                        task.proc.returncode = -os.WTERMSIG(status)
                    break

    def _check_tasks(self):
        now = time.monotonic()
        for task in list(self.tasks.values()):
            if not task.active:
                continue
            if task.restart_at is not None:
                if now >= task.restart_at and not task.intentional_stop:
                    task.restarts += 1
                    self._spawn(task)
                continue
            if task.proc is None:
                continue
            code = task.proc.poll()
            if code is None:
                if task.kill_at is not None and now >= task.kill_at:
                    self._signal_group(task, signal.SIGKILL)
                    task.kill_at = now + self.cancel_grace
                continue
            self._on_exit(task, code)

    def _on_exit(self, task: Task, code: int):
        # Let the reader drain the last output before state says finished.
        if task.reader is not None:
            task.reader.join(timeout=1.0)
        if task.master_fd is not None:
            try:
                os.close(task.master_fd)
            except OSError:
                pass
            task.master_fd = None
        task.exit_code = code
        task.finished_at = time.time()
        task.pid = None
        task.proc = None
        task.stdin = None
        task.kill_at = None
        ran = time.monotonic() - (task.run_started_mono or time.monotonic())
        if ran >= 60:
            task.backoff_index = 0
        should_restart = (
            task.kind == "service"
            and not task.intentional_stop
            and (
                task.restart_policy == "always"
                or (task.restart_policy == "on-failure" and code != 0)
            )
        )
        if should_restart:
            delay = self.backoffs[min(task.backoff_index, len(self.backoffs) - 1)]
            task.backoff_index += 1
            task.restart_at = time.monotonic() + delay
            task.status = "running"  # service is up, between incarnations
            self._write_state(task)
            return
        if task.intentional_stop:
            task.status = "stopped"
        elif code == 0:
            task.status = "exited"
        else:
            task.status = "failed"
        self._write_state(task)

    def _heartbeat(self):
        now = time.monotonic()
        if now - self._last_heartbeat < self.heartbeat_interval:
            return
        self._last_heartbeat = now
        for task in self.tasks.values():
            if task.active:
                self._write_state(task)
        self._write_supervisor_state()

    def step(self):
        """One supervision iteration (also handy for tests)."""
        self.poll_commands()
        with self._lock:
            self._reap_orphans()
            self._check_tasks()
            self._heartbeat()

    def run_forever(self):
        self.setup()
        self._write_supervisor_state()
        while not self._stop.is_set():
            self.step()
            self._stop.wait(self.poll_interval)
        self.shutdown_tasks()

    def start(self):
        self.setup()
        self._write_supervisor_state()
        self._thread = threading.Thread(target=self._run_thread, daemon=True)
        self._thread.start()
        return self

    def _run_thread(self):
        while not self._stop.is_set():
            self.step()
            self._stop.wait(self.poll_interval)

    def shutdown_tasks(self):
        with self._lock:
            for task in self.tasks.values():
                if task.active and task.proc is not None and task.proc.poll() is None:
                    task.intentional_stop = True
                    self._signal_group(task, signal.SIGTERM)
        deadline = time.monotonic() + self.cancel_grace
        while time.monotonic() < deadline:
            with self._lock:
                self._reap_orphans()
                self._check_tasks()
                if not any(t.active and t.proc is not None for t in self.tasks.values()):
                    return
            time.sleep(0.05)
        with self._lock:
            for task in self.tasks.values():
                if task.active and task.proc is not None and task.proc.poll() is None:
                    self._signal_group(task, signal.SIGKILL)
            self._check_tasks()

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None
        self.shutdown_tasks()


def _env_float(name, default):
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def main():
    ipc = os.environ.get("SANDBOX_IPC", "/ipc-runtime")
    home = os.environ.get("SANDBOX_HOME", "/home/agent")
    backoffs = DEFAULT_BACKOFFS
    raw_backoffs = os.environ.get("SANDBOX_RESTART_BACKOFF", "")
    if raw_backoffs:
        try:
            parsed = tuple(float(x) for x in raw_backoffs.split(",") if x.strip())
            if parsed:
                backoffs = parsed
        except ValueError:
            pass
    supervisor = Supervisor(
        ipc,
        home,
        max_tasks=_clamp_int(os.environ.get("SANDBOX_MAX_TASKS"), 8, 1, 256),
        poll_interval=_env_float("SANDBOX_POLL_SEC", 0.1),
        heartbeat_interval=_env_float("SANDBOX_HEARTBEAT_SEC", 5.0),
        cancel_grace=_env_float("SANDBOX_CANCEL_GRACE_SEC", 3.0),
        backoffs=backoffs,
        log_max_bytes=_clamp_int(os.environ.get("SANDBOX_LOG_MAX_BYTES"), LOG_MAX_BYTES, 1024, 1 << 31),
    )

    def _terminate(_signum, _frame):
        supervisor._stop.set()

    signal.signal(signal.SIGTERM, _terminate)
    signal.signal(signal.SIGINT, _terminate)
    if os.getpid() == 1:
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
    print(f"sandbox supervisor ipc={ipc} home={home}", flush=True)
    supervisor.run_forever()


if __name__ == "__main__":
    main()

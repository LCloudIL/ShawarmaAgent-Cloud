"""PID 1 of the dedicated networkless runsc service; exactly one job per lifetime."""

import base64
import errno
from functools import partial
import json
import os
import re
import resource
import signal
import stat
import subprocess
import tempfile
import time

COMMANDS = {
    "python": ["/usr/local/bin/python3", "-I", "-B", "-"],
    "sh": ["/bin/sh", "-s"],
    "js": ["/usr/bin/node", "--max-old-space-size=64", "-"],
}
LABEL = re.compile(r"[a-zA-Z0-9\u0430-\u044f\u0410-\u042f\u0451\u0401\u0456\u0406\u0457\u0407\u0454\u0404\u0491\u0490][a-zA-Z0-9\u0430-\u044f\u0410-\u042f\u0451\u0401\u0456\u0406\u0457\u0407\u0454\u0404\u0491\u0490_.-]{0,63}")
SPOOL = re.compile(r"([0-9a-f]{32})\.(tmp|job|claim|out|result)")
LIMIT, TOTAL, WIRE = 65536, 262144, 1048576
USER, GROUP = 10002, 10001
# Wall seconds → per-process CPU seconds. Container stays limited to 1 CPU.
CPU_SECONDS = {8: 6, 60: 55, 120: 115}
CLAIM_WINDOW = 19
DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
CREATE = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW


def validate(data, token):
    if data["id"] != token or data["protocol"] != 2 or data["language"] not in COMMANDS:
        raise ValueError()
    seconds = data.get("timeout_seconds", 8)
    if type(seconds) is not int or seconds not in CPU_SECONDS:
        raise ValueError()
    code = data["code"].encode()
    if not code.strip() or len(code) > LIMIT or b"\x00" in code:
        raise ValueError()
    inputs, outputs = data["inputs"], data["outputs"]
    if not isinstance(inputs, dict) or not isinstance(outputs, list):
        raise ValueError()
    for items in (inputs, outputs):
        if len(items) > 16 or len(items) != len(set(items)):
            raise ValueError()
        for name in items:
            if not LABEL.fullmatch(name) or ".." in name or name.endswith("."):
                raise ValueError()
    files = {}
    remaining = TOTAL
    for name, value in inputs.items():
        raw = base64.b64decode(value, validate=True)
        if len(raw) > min(remaining, LIMIT):
            raise ValueError()
        files[name] = raw
        remaining -= len(raw)
    return COMMANDS[data["language"]], code, files, outputs, seconds


def validate_env(data):
    user_env = {}
    raw_env = data.get("env")
    if isinstance(raw_env, dict):
        for k, v in list(raw_env.items())[:100]:
            if (
                isinstance(k, str)
                and isinstance(v, str)
                and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", k)
                and k not in ("PATH", "HOME", "LANG", "USER", "SHELL", "PWD", "TMPDIR", "NODE_OPTIONS", "BASH_ENV", "ENV", "IFS", "PYTHONUSERBASE")
                and not k.startswith(("LD_", "DYLD_", "PYTHON", "OMP_", "MKL_", "NUMEXPR_", "OPENBLAS_"))
                and len(v) <= 8192
                and "\x00" not in v
            ):
                user_env[k] = v
    return user_env


def read_regular(parent, name, uid, maximum):
    # No pathname resolution outside this pinned directory. Producers have stopped.
    if not LABEL.fullmatch(name) or ".." in name or name.endswith("."):
        raise ValueError()
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if (
        not stat.S_ISREG(before.st_mode)
        or before.st_nlink != 1
        or before.st_uid != uid
        or before.st_size > maximum
    ):
        raise ValueError()
    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(fd)
        if (
            not os.path.samestat(before, st)
            or st.st_nlink != 1
            or st.st_uid != uid
            or st.st_size > maximum
        ):
            raise ValueError()
        value = f.read(maximum + 1)
        if len(value) != st.st_size:
            raise ValueError()
        return value


def collect(work, requested):
    results = {}
    remaining = TOTAL
    for name in requested:
        try:
            raw = read_regular(work, name, USER, min(remaining, LIMIT))
        except (ValueError, OSError):
            continue
        results[name] = base64.b64encode(raw).decode("ascii")
        remaining -= len(raw)
    return results


def restrict(seconds):
    for limit, n in [
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_CPU, CPU_SECONDS[seconds]),
        (resource.RLIMIT_FSIZE, LIMIT),
        (resource.RLIMIT_NOFILE, 64),
    ]:
        resource.setrlimit(limit, (n, n))
    if hasattr(resource, "RLIMIT_NPROC"):
        try:
            resource.setrlimit(resource.RLIMIT_NPROC, (32, 32))
        except (ValueError, OSError):
            pass


def quiesce():
    # PID 1 adopts detached descendants. Don't export while any writer may remain.
    if os.getpid() != 1:
        raise RuntimeError()
    end = time.monotonic() + 1
    while time.monotonic() < end:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if not pid:
            for entry in os.listdir("/proc"):
                if entry.isdigit() and int(entry) > 1:
                    try:
                        os.kill(int(entry), signal.SIGKILL)
                    except ProcessLookupError:
                        pass
            time.sleep(0.01)
    raise RuntimeError("Sandbox did not quiesce")


def require_supervisor():
    if os.getpid() != 1 or os.getuid() != 0 or os.environ.get("OFFLINE_RUNNER") != "1":
        raise SystemExit("Use the isolated compose profile")


def run(command, code, inputs, outputs, seconds, user_env=None):
    require_supervisor()
    work = os.open("/work", DIRECTORY)
    try:
        for name, raw in inputs.items():
            with os.fdopen(os.open(name, CREATE, 0o644, dir_fd=work), "wb") as f:
                f.write(raw)
                f.flush()
                os.fchown(f.fileno(), USER, USER)
        proc_env = dict(user_env or {})
        proc_env.update(
            {
                "PATH": "/home/agent/.local/bin:/home/agent/.npm-global/bin:/usr/local/bin:/usr/bin:/bin",
                "HOME": "/home/agent" if os.path.isdir("/home/agent") else "/tmp",
                "PYTHONUSERBASE": "/home/agent/.local",
                "npm_config_prefix": "/home/agent/.npm-global",
                "PIP_CACHE_DIR": "/home/agent/.cache/pip",
                "LANG": "C.UTF-8",
                "MPLCONFIGDIR": "/tmp/mpl",
                "MPLBACKEND": "Agg",
                "PYTHONDONTWRITEBYTECODE": "1",
                "OPENBLAS_NUM_THREADS": "1",
                "OMP_NUM_THREADS": "1",
                "MKL_NUM_THREADS": "1",
                "NUMEXPR_NUM_THREADS": "1",
            }
        )
        with tempfile.TemporaryFile(dir="/tmp") as out:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=out,
                stderr=subprocess.STDOUT,
                cwd="/work",
                env=proc_env,
                start_new_session=True,
                close_fds=True,
                user=USER,
                group=USER,
                extra_groups=(),
                preexec_fn=partial(restrict, seconds),
            )
            started = time.monotonic_ns()
            try:
                process.communicate(input=code, timeout=seconds)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=1)
                duration = (time.monotonic_ns() - started) // 1_000_000
                quiesce()
                return {
                    "exit": 124,
                    "duration_ms": duration,
                    "output": f"Execution time exceeded ({seconds} s)",
                    "files": {},
                }
            duration = (time.monotonic_ns() - started) // 1_000_000
            quiesce()
            out.seek(0)
            block = out.read(24001)
            output = block[:24000].decode("utf8", "replace")
            if len(block) > 24000:
                output += "\n[Output truncated]"
            return {
                "exit": process.returncode,
                "duration_ms": duration,
                "output": output,
                "files": collect(work, outputs) if process.returncode == 0 else {},
            }
    finally:
        os.close(work)


def remove(root, name):
    try:
        os.unlink(name, dir_fd=root)
    except FileNotFoundError:
        pass


def serve(root):
    while True:
        for name in os.listdir(root):
            entry = SPOOL.fullmatch(name)
            if not entry:
                continue
            token, ext = entry.groups()
            try:
                age = (
                    time.time()
                    - os.stat(name, dir_fd=root, follow_symlinks=False).st_mtime
                )
                if age > (CLAIM_WINDOW if ext == "job" else 180):
                    remove(root, name)
                    continue
                if ext != "job":
                    continue
                claimed = token + ".claim"
                os.rename(name, claimed, src_dir_fd=root, dst_dir_fd=root)
            except FileNotFoundError:
                continue  # Timeout or another supervisor won the rename.
            try:
                raw = read_regular(root, claimed, GROUP, WIRE)
                remove(root, claimed)
                parsed_raw = json.loads(raw)
                result = run(*validate(parsed_raw, token), user_env=validate_env(parsed_raw))
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.ENOMEM):
                    result = {
                        "exit": 125,
                        "output": "Insufficient sandbox resources. Increase RUNNER_PIDS / RUNNER_MEM",
                        "files": {},
                    }
                else:
                    result = {
                        "exit": 1,
                        "output": "Isolated job error",
                        "files": {},
                    }
            except Exception:
                result = {
                    "exit": 1,
                    "output": "Isolated job error",
                    "files": {},
                }
            finally:
                remove(root, claimed)
            tmp = token + ".out"
            with os.fdopen(os.open(tmp, CREATE, 0o600, dir_fd=root), "wb") as f:
                f.write(
                    json.dumps(
                        dict(result, id=token, protocol=2), ensure_ascii=False
                    ).encode()
                )
                f.flush()
                os.fchown(f.fileno(), 0, GROUP)
                os.fchmod(f.fileno(), 0o640)
            os.rename(tmp, token + ".result", src_dir_fd=root, dst_dir_fd=root)
            return
        time.sleep(0.2)


if __name__ == "__main__":
    require_supervisor()
    root = os.open("/ipc", DIRECTORY)
    os.fchown(root, 0, GROUP)
    os.fchmod(root, 0o2770)
    started = time.monotonic()
    serve(root)
    os.close(root)
    # Docker doubles restart backoff for lifetimes shorter than ten seconds.
    time.sleep(max(0, 10.1 - (time.monotonic() - started)))

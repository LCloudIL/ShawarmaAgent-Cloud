"""RC4 egress forward-proxy: policy, allowlist, IP/DNS safety, audit log."""

import hashlib
import importlib.util
import json
import socket
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("egress_serve", ROOT / "egress" / "serve.py")
egress = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(egress)

PUBLIC_IP = "93.184.216.34"
TOKENS = {"packages": "pkg-token-aaa", "full": "full-token-bbb", "expired": "old-token-ccc"}


def _policy_file(path: Path):
    now = time.time()
    tokens = {}
    for mode, token in (("packages", TOKENS["packages"]), ("full", TOKENS["full"])):
        digest = hashlib.sha256(token.encode()).hexdigest()
        tokens[digest] = {"mode": mode, "chat_id": f"chat-{mode}", "exp": now + 3600}
    digest = hashlib.sha256(TOKENS["expired"].encode()).hexdigest()
    tokens[digest] = {"mode": "full", "chat_id": "chat-old", "exp": now - 10}
    path.write_text(json.dumps({"tokens": tokens}), encoding="utf-8")


class Upstream:
    """Fake origin: answers HTTP requests, echoes anything else (CONNECT)."""

    def __init__(self):
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.addr = self.sock.getsockname()
        self.received = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self):
        self.sock.settimeout(0.2)
        while not self._stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except (socket.timeout, OSError):
                continue
            threading.Thread(target=self._handle, args=(conn,), daemon=True).start()

    def _handle(self, conn):
        conn.settimeout(5)
        try:
            data = conn.recv(65536)
            if not data:
                return
            self.received.append(data)
            if data.split(b" ", 1)[0] in (b"GET", b"POST", b"HEAD", b"PUT", b"DELETE"):
                body = b"origin-ok"
                conn.sendall(
                    b"HTTP/1.1 200 OK\r\nContent-Length: " + str(len(body)).encode()
                    + b"\r\nConnection: close\r\n\r\n" + body
                )
            else:
                conn.sendall(b"echo:" + data)
                while True:  # keep echoing until the tunnel closes
                    chunk = conn.recv(65536)
                    if not chunk:
                        break
                    self.received.append(chunk)
                    conn.sendall(b"echo:" + chunk)
        except OSError:
            pass
        finally:
            conn.close()

    def close(self):
        self._stop.set()
        self.sock.close()


@pytest.fixture()
def proxy(tmp_path):
    policy = tmp_path / "policy.json"
    log = tmp_path / "egress.jsonl"
    _policy_file(policy)
    upstream = Upstream()
    resolved = []
    connected = []

    def resolver(host, port):
        resolved.append(host)
        return {
            "pypi.org": [PUBLIC_IP],
            "example.com": [PUBLIC_IP],
            "mixed.example.com": [PUBLIC_IP, "10.0.0.5"],
            "private.example.com": ["192.168.1.10"],
        }[host]

    def connector(ip, port, timeout):
        connected.append((ip, port))
        return socket.create_connection(upstream.addr, timeout=timeout)

    server = egress.make_server(
        "127.0.0.1",
        0,
        policy_path=str(policy),
        log_path=str(log),
        resolver=resolver,
        connector=connector,
        idle_timeout=5,
    )
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    thread.start()
    yield {
        "addr": server.server_address,
        "log": log,
        "upstream": upstream,
        "resolved": resolved,
        "connected": connected,
    }
    server.shutdown()
    server.server_close()
    upstream.close()


def request(proxy, raw: bytes, read_until_close=True) -> bytes:
    with socket.create_connection(proxy["addr"], timeout=5) as sock:
        sock.sendall(raw)
        sock.settimeout(5)
        chunks = []
        try:
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
                if not read_until_close and b"\r\n\r\n" in b"".join(chunks):
                    break
        except socket.timeout:
            pass
        return b"".join(chunks)


def auth(mode):
    return f"Proxy-Authorization: Bearer {TOKENS[mode]}\r\n".encode()


def log_records(proxy):
    # The audit line is written as the handler finishes; poll briefly.
    for _ in range(50):
        if proxy["log"].exists() and proxy["log"].read_text(encoding="utf-8").strip():
            lines = proxy["log"].read_text(encoding="utf-8").strip().splitlines()
            try:
                return [json.loads(line) for line in lines]
            except ValueError:
                pass
        time.sleep(0.05)
    return []


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------

def test_missing_and_unknown_token_get_407(proxy):
    resp = request(proxy, b"GET http://pypi.org/simple/ HTTP/1.1\r\nHost: pypi.org\r\n\r\n")
    assert resp.startswith(b"HTTP/1.1 407")
    assert b"Proxy-Authenticate: Bearer" in resp

    resp = request(
        proxy,
        b"GET http://pypi.org/simple/ HTTP/1.1\r\nHost: pypi.org\r\n"
        b"Proxy-Authorization: Bearer nope\r\n\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 407")
    assert proxy["connected"] == []


def test_expired_token_get_407(proxy):
    resp = request(
        proxy,
        b"CONNECT pypi.org:443 HTTP/1.1\r\nHost: pypi.org:443\r\n" + auth("expired") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 407")
    assert proxy["connected"] == []
    records = log_records(proxy)
    assert records[-1]["decision"] == "deny"
    assert records[-1]["reason"] == "expired_token"


# ---------------------------------------------------------------------------
# Allowlist / modes
# ---------------------------------------------------------------------------

def test_packages_mode_allows_allowlisted_http(proxy):
    resp = request(
        proxy,
        b"GET http://pypi.org/simple/?token=should-not-be-logged HTTP/1.1\r\n"
        b"Host: pypi.org\r\n" + auth("packages") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 200")
    assert b"origin-ok" in resp
    # Connected to the verified IP, Host preserved, proxy auth stripped.
    assert proxy["connected"] == [(PUBLIC_IP, 80)]
    forwarded = proxy["upstream"].received[0]
    assert forwarded.startswith(b"GET /simple/?token=should-not-be-logged HTTP/1.1")
    assert b"Host: pypi.org" in forwarded
    assert b"Proxy-Authorization" not in forwarded
    assert TOKENS["packages"].encode() not in forwarded


def test_packages_mode_denies_non_allowlisted_host_without_dns(proxy):
    resp = request(
        proxy,
        b"GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n" + auth("packages") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 403")
    assert b"host_not_allowlisted" in resp
    assert "example.com" not in proxy["resolved"]
    assert proxy["connected"] == []

    # Subdomains of allowlisted hosts are not implicitly allowed.
    with pytest.raises(egress.Deny) as exc:
        egress.validate_target("sub.pypi.org", 443, "packages", resolver=lambda h, p: [PUBLIC_IP])
    assert exc.value.reason == "host_not_allowlisted"
    # Nor are public IP literals in packages mode.
    with pytest.raises(egress.Deny):
        egress.validate_target(PUBLIC_IP, 443, "packages", resolver=lambda h, p: [PUBLIC_IP])


def test_full_mode_allows_any_public_host(proxy):
    resp = request(
        proxy,
        b"GET http://example.com/path HTTP/1.1\r\nHost: example.com\r\n" + auth("full") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 200")
    assert proxy["connected"] == [(PUBLIC_IP, 80)]


def test_only_ports_80_and_443(proxy):
    for target in (b"pypi.org:22", b"pypi.org:8080"):
        resp = request(
            proxy,
            b"CONNECT " + target + b" HTTP/1.1\r\n" + auth("packages") + b"\r\n",
        )
        assert resp.startswith(b"HTTP/1.1 403"), target
        assert b"port_not_allowed" in resp
    assert proxy["connected"] == []


def test_connect_tunnel_passes_bytes(proxy):
    with socket.create_connection(proxy["addr"], timeout=5) as sock:
        sock.sendall(b"CONNECT pypi.org:443 HTTP/1.1\r\nHost: pypi.org:443\r\n" + auth("packages") + b"\r\n")
        sock.settimeout(5)
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = sock.recv(4096)
            assert chunk
            head += chunk
        assert head.startswith(b"HTTP/1.1 200")
        sock.sendall(b"tls-bytes")
        assert sock.recv(4096) == b"echo:tls-bytes"
    assert proxy["connected"] == [(PUBLIC_IP, 443)]


# ---------------------------------------------------------------------------
# IP literal / DNS safety
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "authority",
    [
        "127.0.0.1:443",
        "10.0.0.1:443",
        "172.16.0.1:443",
        "192.168.0.1:443",
        "169.254.169.254:80",        # cloud metadata
        "100.64.0.1:443",            # CGNAT shared space
        "0.0.0.0:443",
        "[::1]:443",
        "[fd00:ec2::254]:80",        # IPv6 metadata / ULA
        "[fe80::1]:443",             # link-local
        "[::ffff:127.0.0.1]:443",    # v4-mapped loopback
        "[64:ff9b::a9fe:a9fe]:80",   # NAT64-embedded 169.254.169.254
        "localhost:443",
    ],
)
def test_private_ip_literals_denied(authority):
    with pytest.raises(egress.Deny) as exc:
        host, port = egress.parse_authority(authority, 443)
        egress.validate_target(host, port, "full", resolver=lambda h, p: [PUBLIC_IP])
    assert exc.value.reason in ("non_public_ip", "bad_host")


@pytest.mark.parametrize(
    "authority",
    [
        "0x7f.0.0.1:443",
        "0x7f000001:443",
        "2130706433:443",
        "127.1:443",
        "127.0.1:443",
        "0177.0.0.1:443",
        "3232235521:443",   # 192.168.0.1 as integer
        "2852039166:80",    # 169.254.169.254 as integer
    ],
)
def test_nonstandard_ip_forms_rejected(authority):
    with pytest.raises(egress.Deny):
        egress.parse_authority(authority, 443)


def test_connect_to_private_ip_denied_end_to_end(proxy):
    for target in (b"127.0.0.1:443", b"169.254.169.254:80", b"0x7f.0.0.1:443", b"[::1]:443"):
        resp = request(proxy, b"CONNECT " + target + b" HTTP/1.1\r\n" + auth("full") + b"\r\n")
        assert resp.startswith(b"HTTP/1.1 403"), target
    assert proxy["connected"] == []


def test_dns_answers_must_all_be_public(proxy):
    # Mixed public+private answer: rebinding attempt, deny everything.
    resp = request(
        proxy,
        b"GET http://mixed.example.com/ HTTP/1.1\r\nHost: mixed.example.com\r\n" + auth("full") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 403")
    assert b"non_public_ip" in resp
    # Name resolving only to a private address is denied too.
    resp = request(
        proxy,
        b"GET http://private.example.com/ HTTP/1.1\r\nHost: private.example.com\r\n" + auth("full") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 403")
    assert proxy["connected"] == []


def test_credentials_in_url_rejected(proxy):
    resp = request(
        proxy,
        b"GET http://user:pass@pypi.org/simple/ HTTP/1.1\r\nHost: pypi.org\r\n" + auth("packages") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 400")
    assert proxy["connected"] == []


def test_origin_form_and_https_absolute_uri_rejected(proxy):
    resp = request(proxy, b"GET /simple/ HTTP/1.1\r\nHost: pypi.org\r\n" + auth("packages") + b"\r\n")
    assert resp.startswith(b"HTTP/1.1 400")
    resp = request(
        proxy,
        b"GET https://pypi.org/simple/ HTTP/1.1\r\nHost: pypi.org\r\n" + auth("packages") + b"\r\n",
    )
    assert resp.startswith(b"HTTP/1.1 400")


# ---------------------------------------------------------------------------
# Audit log
# ---------------------------------------------------------------------------

def test_audit_log_has_no_query_or_token(proxy):
    request(
        proxy,
        b"GET http://pypi.org/simple/?secret=query-value HTTP/1.1\r\n"
        b"Host: pypi.org\r\n" + auth("packages") + b"\r\n",
    )
    records = log_records(proxy)
    assert records, "expected an audit record"
    record = records[-1]
    assert record["decision"] == "allow"
    assert record["host"] == "pypi.org"
    assert record["ip"] == PUBLIC_IP
    assert record["mode"] == "packages"
    assert record["chat_id"] == "chat-packages"
    assert record["bytes_in"] > 0 and record["bytes_out"] > 0
    raw = proxy["log"].read_text(encoding="utf-8")
    assert "secret" not in raw and "query-value" not in raw
    assert TOKENS["packages"] not in raw
    assert "/simple/" not in raw


def test_audit_log_rotation(tmp_path):
    log = tmp_path / "egress.jsonl"
    audit = egress.AuditLog(str(log), max_bytes=512, backups=3)
    for i in range(60):
        audit.write({"ts": i, "host": "pypi.org", "decision": "allow", "reason": "ok"})
    assert log.stat().st_size <= 512 + 128
    assert (tmp_path / "egress.jsonl.1").exists()
    assert not (tmp_path / "egress.jsonl.4").exists()


def test_allowlist_matches_contract():
    assert egress.ALLOWLIST == {
        "pypi.org",
        "files.pythonhosted.org",
        "registry.npmjs.org",
        "deb.debian.org",
        "archive.ubuntu.com",
        "security.ubuntu.com",
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "raw.githubusercontent.com",
        "codeload.github.com",
    }
    assert egress.ALLOWED_PORTS == {80, 443}

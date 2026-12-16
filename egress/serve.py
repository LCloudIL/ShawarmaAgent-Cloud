"""Authenticated HTTP forward-proxy for the sandbox/runner egress policy.

Stdlib only.  The proxy is the *only* route out of the internal
``egress_net`` network: clients present ``Proxy-Authorization: Bearer
<token>`` and the token's SHA-256 must be present (and unexpired) in the
policy file written by the api/worker services::

    {"tokens": {"<sha256hex>": {"mode": "packages"|"full",
                                 "chat_id": "...", "exp": 1730000000}}}

Modes
-----
packages : exact-match allowlist of package-registry hosts, ports 80/443.
full     : any public host, ports 80/443.

Safety invariants
-----------------
* No credentials in the request URL, no non-standard IP literal forms
  (``0x7f.0.0.1``, ``2130706433``, ``127.1``, octal parts, ... are all
  rejected outright rather than reinterpreted).
* Canonical IP literals and *every* DNS answer must be globally routable;
  private / loopback / link-local / multicast / reserved / ULA / CGNAT /
  documentation / metadata addresses are denied, including IPv4 embedded
  in IPv6 (mapped, 6to4, Teredo, NAT64).
* DNS is resolved once per connection and the proxy connects to a
  verified IP from that answer set, so a rebinding second resolution
  cannot redirect the connection.  For plain HTTP the original ``Host``
  header is preserved; for CONNECT the TLS bytes (incl. SNI) pass through
  untouched inside the tunnel to the verified IP.
* Connect timeout, idle timeout, per-connection byte cap and a parallel
  connection limit bound every tunnel.
* The JSONL audit log records host/IP/mode/decision/bytes only -- never
  the URL path/query and never tokens.  It rotates at 5 MiB, 3 backups.
"""

from __future__ import annotations

import base64

import hashlib
import hmac
import ipaddress
import json
import os
import re
import select
import socket
import socketserver
import threading
import time
from urllib.parse import urlsplit

ALLOWLIST = frozenset(
    {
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
)
ALLOWED_PORTS = frozenset({80, 443})
MODES = frozenset({"packages", "full"})

DEFAULT_MAX_BYTES = 512 * 1024 * 1024
DEFAULT_MAX_CONN = 64
CONNECT_TIMEOUT = 10.0
IDLE_TIMEOUT = 60.0
HEADER_LIMIT = 64 * 1024
LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_BACKUPS = 3

_HOST_LABEL = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
# A dotted part that some resolver might read as a number: decimal, octal
# (leading zero) or hex.  Used to spot non-canonical IP spellings.
_NUMERIC_PART = re.compile(r"^(0[xX][0-9a-fA-F]+|[0-9]+)$")


class Deny(Exception):
    """Policy denial; ``reason`` is a stable machine-readable code."""

    def __init__(self, reason: str, status: int = 403):
        super().__init__(reason)
        self.reason = reason
        self.status = status


# --------------------------------------------------------------------------
# Host / IP validation
# --------------------------------------------------------------------------

def _embedded_ipv4(ip: ipaddress.IPv6Address):
    """IPv4 addresses embedded in an IPv6 address, if any."""
    out = []
    if ip.ipv4_mapped is not None:
        out.append(ip.ipv4_mapped)
    if ip.sixtofour is not None:
        out.append(ip.sixtofour)
    if ip.teredo is not None:
        out.extend(ip.teredo)  # (server, client)
    # NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48.
    packed = ip.packed
    if packed[:12] == bytes.fromhex("0064ff9b0000000000000000") or packed[:6] == bytes.fromhex("0064ff9b0001"):
        out.append(ipaddress.IPv4Address(packed[12:]))
    return out


def is_public_ip(value) -> bool:
    """True only for globally routable unicast addresses."""
    try:
        ip = value if isinstance(value, (ipaddress.IPv4Address, ipaddress.IPv6Address)) else ipaddress.ip_address(value)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        for embedded in _embedded_ipv4(ip):
            if not is_public_ip(embedded):
                return False
        if _embedded_ipv4(ip):
            # Mapped/translated forms are never needed for egress; the
            # client can use the plain IPv4 literal instead.
            return False
    if (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or getattr(ip, "is_site_local", False)
    ):
        return False
    return True


def _looks_like_nonstandard_ip(host: str) -> bool:
    """Detect IP spellings inet_aton-style parsers accept but we must not.

    Canonical dotted-quad IPv4 is handled by the caller before this check;
    anything else made purely of numeric/hex dotted parts (``127.1``,
    ``0x7f.0.0.1``, ``0177.0.0.1``, ``2130706433``, ``0x7f000001``) is a
    non-standard IP form and is rejected wholesale.
    """
    if re.fullmatch(r"0[xX][0-9a-fA-F]+", host):
        return True
    parts = host.split(".")
    if all(_NUMERIC_PART.match(p) for p in parts):
        return True
    return False


def normalize_host(raw: str) -> str:
    """Return the canonical host (lowercase, IDNA, no trailing dot).

    Raises Deny for empty/garbage hosts and non-standard IP forms.
    Canonical IP literals are returned as their ``ipaddress`` string.
    """
    if not raw or len(raw) > 253:
        raise Deny("bad_host", 400)
    host = raw.strip()
    if host != raw or any(c in host for c in " \t\r\n/@%#?[]_\\"):
        raise Deny("bad_host", 400)
    # IPv6 literal (brackets already stripped by the caller).
    if ":" in host:
        try:
            return str(ipaddress.IPv6Address(host))
        except ValueError:
            raise Deny("bad_host", 400) from None
    host = host.rstrip(".")
    if not host:
        raise Deny("bad_host", 400)
    lowered = host.lower()
    # Canonical IPv4?
    parts = lowered.split(".")
    if len(parts) == 4 and all(p.isdigit() and str(int(p)) == p and int(p) <= 255 for p in parts):
        return str(ipaddress.IPv4Address(lowered))
    if _looks_like_nonstandard_ip(lowered):
        raise Deny("nonstandard_ip", 403)
    # Hostname: IDNA-encode, then validate labels strictly.
    try:
        ascii_host = lowered.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        raise Deny("bad_host", 400) from None
    if ascii_host == "localhost" or ascii_host.endswith(".localhost"):
        raise Deny("non_public_ip", 403)
    if len(ascii_host) > 253 or "." not in ascii_host:
        # Single-label names (intranet, "metadata", ...) never egress.
        raise Deny("bad_host", 403)
    labels = ascii_host.split(".")
    if any(not _HOST_LABEL.match(label) for label in labels):
        raise Deny("bad_host", 400)
    if labels[-1].isdigit():
        raise Deny("nonstandard_ip", 403)
    return ascii_host


def parse_authority(authority: str, default_port: int):
    """Parse ``host[:port]`` / ``[v6][:port]``; reject credentials."""
    if not authority or "@" in authority:
        raise Deny("credentials_in_url" if "@" in authority else "bad_authority", 400)
    if authority.startswith("["):
        end = authority.find("]")
        if end < 0:
            raise Deny("bad_authority", 400)
        host_raw = authority[1:end]
        rest = authority[end + 1 :]
        if rest == "":
            port = default_port
        elif rest.startswith(":") and rest[1:].isdigit():
            port = int(rest[1:])
        else:
            raise Deny("bad_authority", 400)
    else:
        if authority.count(":") > 1:
            raise Deny("bad_authority", 400)
        if ":" in authority:
            host_raw, _, port_s = authority.rpartition(":")
            if not port_s.isdigit():
                raise Deny("bad_authority", 400)
            port = int(port_s)
        else:
            host_raw, port = authority, default_port
    if not (1 <= port <= 65535):
        raise Deny("bad_port", 400)
    return normalize_host(host_raw), port


def default_resolver(host: str, port: int):
    """Resolve once; return the list of IP strings from getaddrinfo."""
    infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    ips = []
    for _family, _type, _proto, _canon, sockaddr in infos:
        ip = sockaddr[0]
        if ip not in ips:
            ips.append(ip)
    return ips


def validate_target(host: str, port: int, mode: str, resolver=None):
    """Apply mode/port/IP policy; return verified IPs to connect to.

    ``host`` must already be normalized.  Raises Deny on any violation.
    Every resolved address must be public, otherwise the whole name is
    denied (a mixed answer is a rebinding attempt until proven otherwise).
    """
    if mode not in MODES:
        raise Deny("bad_mode", 403)
    if port not in ALLOWED_PORTS:
        raise Deny("port_not_allowed", 403)
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if mode == "packages" and host not in ALLOWLIST:
        raise Deny("host_not_allowlisted", 403)
    if literal is not None:
        if not is_public_ip(literal):
            raise Deny("non_public_ip", 403)
        return [str(literal)]
    resolve = resolver or default_resolver
    try:
        ips = resolve(host, port)
    except (socket.gaierror, UnicodeError, OSError):
        raise Deny("dns_failed", 502) from None
    if not ips:
        raise Deny("dns_failed", 502)
    verified = []
    for ip in ips:
        # Strip any IPv6 scope id; scoped addresses are never public.
        text = str(ip).split("%", 1)[0]
        if "%" in str(ip) or not is_public_ip(text):
            raise Deny("non_public_ip", 403)
        verified.append(text)
    return verified


# --------------------------------------------------------------------------
# Policy file / audit log
# --------------------------------------------------------------------------

class PolicyStore:
    """Reads the token policy file fresh on every authentication.

    Reading per request keeps revocation/expiry immediate; the file is
    small (one entry per live chat grant).  A missing or corrupt file
    denies everything.
    """

    def __init__(self, path: str):
        self.path = path

    def authenticate(self, token: str | None, now: float | None = None):
        """Return ``(entry, None)`` or ``(None, reason)``."""
        if not token:
            return None, "missing_token"
        try:
            with open(self.path, "rb") as fh:
                data = json.loads(fh.read(1024 * 1024).decode("utf-8"))
            tokens = data["tokens"]
            if not isinstance(tokens, dict):
                raise ValueError
        except (OSError, ValueError, KeyError, TypeError):
            return None, "policy_unavailable"
        digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
        entry = None
        for known, candidate in tokens.items():
            if isinstance(known, str) and hmac.compare_digest(known.lower(), digest):
                entry = candidate
        if not isinstance(entry, dict):
            return None, "unknown_token"
        if entry.get("mode") not in MODES:
            return None, "bad_mode"
        try:
            exp = float(entry["exp"])
        except (KeyError, TypeError, ValueError):
            return None, "bad_expiry"
        if exp <= (time.time() if now is None else now):
            return None, "expired_token"
        return entry, None


class AuditLog:
    """Append-only JSONL log with size rotation (5 MiB x 3 backups)."""

    def __init__(self, path: str, max_bytes: int = LOG_MAX_BYTES, backups: int = LOG_BACKUPS):
        self.path = path
        self.max_bytes = max_bytes
        self.backups = backups
        self._lock = threading.Lock()

    def _rotate(self):
        for idx in range(self.backups, 0, -1):
            src = self.path if idx == 1 else f"{self.path}.{idx - 1}"
            dst = f"{self.path}.{idx}"
            try:
                os.replace(src, dst)
            except OSError:
                pass

    def write(self, record: dict):
        line = (json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with self._lock:
            try:
                parent = os.path.dirname(self.path)
                if parent:
                    os.makedirs(parent, exist_ok=True)
                try:
                    size = os.path.getsize(self.path)
                except OSError:
                    size = 0
                if size and size + len(line) > self.max_bytes:
                    self._rotate()
                with open(self.path, "ab") as fh:
                    fh.write(line)
            except OSError:
                # Auditing must never take the proxy down, but a failed
                # write is visible in the container log via stderr.
                print(f"egress: cannot write audit log {self.path}", flush=True)


# --------------------------------------------------------------------------
# Proxy server
# --------------------------------------------------------------------------

def _connect(ip: str, port: int, timeout: float):
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((ip, port))
    except BaseException:
        sock.close()
        raise
    return sock


class EgressServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        address,
        *,
        policy_path: str,
        log_path: str,
        max_bytes: int = DEFAULT_MAX_BYTES,
        max_conn: int = DEFAULT_MAX_CONN,
        connect_timeout: float = CONNECT_TIMEOUT,
        idle_timeout: float = IDLE_TIMEOUT,
        resolver=None,
        connector=None,
        log_max_bytes: int = LOG_MAX_BYTES,
    ):
        self.policy = PolicyStore(policy_path)
        self.audit = AuditLog(log_path, max_bytes=log_max_bytes)
        self.max_bytes = max_bytes
        self.connect_timeout = connect_timeout
        self.idle_timeout = idle_timeout
        self.resolver = resolver
        self.connector = connector or _connect
        self._slots = threading.BoundedSemaphore(max_conn)
        super().__init__(address, _Handler)


def make_server(host="0.0.0.0", port=8080, **kwargs) -> EgressServer:
    return EgressServer((host, port), **kwargs)


class _Handler(socketserver.BaseRequestHandler):
    # Populated as the request is understood, for the audit record.
    chat_id = None
    mode = None
    host = None
    ip = None
    bytes_in = 0   # upstream -> client (download)
    bytes_out = 0  # client -> upstream (upload)

    # -- plumbing ---------------------------------------------------------
    def _send_status(self, status: int, reason: str):
        phrases = {
            400: "Bad Request",
            403: "Forbidden",
            407: "Proxy Authentication Required",
            502: "Bad Gateway",
            503: "Service Unavailable",
        }
        body = f"{reason}\n".encode()
        lines = [
            f"HTTP/1.1 {status} {phrases.get(status, 'Error')}",
            "Content-Type: text/plain; charset=utf-8",
            f"Content-Length: {len(body)}",
            "Connection: close",
        ]
        if status == 407:
            lines.append('Proxy-Authenticate: Bearer realm="egress"')
        try:
            self.request.sendall(("\r\n".join(lines) + "\r\n\r\n").encode() + body)
        except OSError:
            pass

    def _audit(self, decision: str, reason: str):
        self.server.audit.write(
            {
                "ts": time.time(),
                "chat_id": self.chat_id,
                "host": self.host,
                "ip": self.ip,
                "mode": self.mode,
                "decision": decision,
                "reason": reason,
                "bytes_in": self.bytes_in,
                "bytes_out": self.bytes_out,
            }
        )

    def _read_headers(self):
        """Return (request_line, [(name, value)], leftover_bytes)."""
        self.request.settimeout(self.server.idle_timeout)
        buf = b""
        while b"\r\n\r\n" not in buf:
            if len(buf) > HEADER_LIMIT:
                raise Deny("headers_too_large", 400)
            chunk = self.request.recv(16384)
            if not chunk:
                raise Deny("empty_request", 400)
            buf += chunk
        head, leftover = buf.split(b"\r\n\r\n", 1)
        lines = head.split(b"\r\n")
        try:
            request_line = lines[0].decode("latin-1")
            headers = []
            for raw in lines[1:]:
                if raw[:1] in (b" ", b"\t"):
                    raise Deny("bad_headers", 400)  # obs-fold: reject
                name, sep, value = raw.partition(b":")
                if not sep or not name.strip():
                    raise Deny("bad_headers", 400)
                headers.append((name.decode("latin-1").strip(), value.decode("latin-1").strip()))
        except UnicodeDecodeError:
            raise Deny("bad_headers", 400) from None
        return request_line, headers, leftover

    @staticmethod
    def _header(headers, name):
        values = [v for n, v in headers if n.lower() == name]
        return values

    def _authenticate(self, headers):
        values = self._header(headers, "proxy-authorization")
        token = None
        if len(values) == 1:
            scheme, _, rest = values[0].partition(" ")
            rest = rest.strip()
            if scheme.lower() == "bearer" and rest and " " not in rest:
                token = rest
            elif scheme.lower() == "basic" and rest:
                # Standard tools (pip/curl/npm/apt/git) turn
                # http_proxy=http://user:token@egress:8080 into Basic auth.
                try:
                    decoded = base64.b64decode(rest, validate=True).decode()
                except Exception:
                    decoded = ""
                user, _, password = decoded.partition(":")
                token = password or user or None
        entry, reason = self.server.policy.authenticate(token)
        if entry is None:
            raise Deny(reason, 407)
        self.chat_id = entry.get("chat_id")
        self.mode = entry["mode"]

    def handle(self):
        self.chat_id = self.mode = self.host = self.ip = None
        self.bytes_in = self.bytes_out = 0
        if not self.server._slots.acquire(blocking=False):
            self._send_status(503, "too_many_connections")
            self._audit("deny", "too_many_connections")
            return
        try:
            self._handle()
        except Deny as deny:
            self._send_status(deny.status, deny.reason)
            self._audit("deny", deny.reason)
        except (OSError, socket.timeout):
            self._audit("deny", "io_error")
        finally:
            self.server._slots.release()
            try:
                self.request.close()
            except OSError:
                pass

    def _handle(self):
        request_line, headers, leftover = self._read_headers()
        parts = request_line.split(" ")
        if len(parts) != 3 or not parts[2].startswith("HTTP/"):
            raise Deny("bad_request_line", 400)
        method, target, _version = parts
        if not re.fullmatch(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+", method):
            raise Deny("bad_method", 400)
        self._authenticate(headers)

        if method.upper() == "CONNECT":
            host, port = parse_authority(target, 443)
            self.host = host
            ips = validate_target(host, port, self.mode, self.server.resolver)
            upstream = self._open_upstream(ips, port)
            try:
                self.request.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                reason = self._relay(upstream, leftover)
            finally:
                upstream.close()
            self._audit("allow", reason)
            return

        # Plain HTTP: absolute-URI form only.
        split = urlsplit(target)
        if split.scheme.lower() != "http" or not split.netloc:
            raise Deny("absolute_uri_required", 400)
        if split.username or split.password or "@" in split.netloc:
            raise Deny("credentials_in_url", 400)
        if split.fragment:
            raise Deny("bad_url", 400)
        host, port = parse_authority(split.netloc, 80)
        self.host = host
        # Request-smuggling hygiene: one consistent Content-Length, and
        # never Content-Length together with Transfer-Encoding.
        lengths = self._header(headers, "content-length")
        if len(set(lengths)) > 1 or (lengths and self._header(headers, "transfer-encoding")):
            raise Deny("bad_headers", 400)
        if lengths and not lengths[0].isdigit():
            raise Deny("bad_headers", 400)

        ips = validate_target(host, port, self.mode, self.server.resolver)
        upstream = self._open_upstream(ips, port)
        try:
            path = split.path or "/"
            if split.query:
                path += "?" + split.query
            forwarded = [f"{method} {path} HTTP/1.1"]
            seen_host = False
            for name, value in headers:
                lname = name.lower()
                if lname in ("proxy-authorization", "proxy-connection", "connection", "keep-alive", "te", "trailer", "upgrade"):
                    continue
                if lname == "host":
                    seen_host = True
                forwarded.append(f"{name}: {value}")
            if not seen_host:
                authority = f"[{host}]" if ":" in host else host
                if port != 80:
                    authority += f":{port}"
                forwarded.append(f"Host: {authority}")
            forwarded.append("Connection: close")
            head = ("\r\n".join(forwarded) + "\r\n\r\n").encode("latin-1")
            upstream.sendall(head)
            self.bytes_out += len(head)
            reason = self._relay(upstream, leftover)
        finally:
            upstream.close()
        self._audit("allow", reason)

    def _open_upstream(self, ips, port):
        last_error = None
        for ip in ips:
            try:
                sock = self.server.connector(ip, port, self.server.connect_timeout)
                self.ip = ip
                return sock
            except OSError as exc:  # try the next *verified* address
                last_error = exc
        raise Deny("connect_failed", 502) from last_error

    def _relay(self, upstream, initial: bytes) -> str:
        """Bidirectional relay with idle timeout and byte cap."""
        client = self.request
        if initial:
            upstream.sendall(initial)
            self.bytes_out += len(initial)
        for sock in (client, upstream):
            sock.settimeout(None)
            sock.setblocking(False)
        last_activity = time.monotonic()
        open_sides = {client: upstream, upstream: client}
        while open_sides:
            if self.bytes_in + self.bytes_out > self.server.max_bytes:
                return "byte_limit"
            timeout = self.server.idle_timeout - (time.monotonic() - last_activity)
            if timeout <= 0:
                return "idle_timeout"
            readable, _, _ = select.select(list(open_sides), [], [], min(timeout, 5.0))
            if not readable:
                continue
            for src in readable:
                try:
                    data = src.recv(65536)
                except (BlockingIOError, InterruptedError):
                    continue
                except OSError:
                    return "io_error"
                if not data:
                    dst = open_sides.pop(src)
                    try:
                        dst.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
                    continue
                last_activity = time.monotonic()
                if src is upstream:
                    self.bytes_in += len(data)
                else:
                    self.bytes_out += len(data)
                if self.bytes_in + self.bytes_out > self.server.max_bytes:
                    return "byte_limit"
                dst = open_sides[src]
                dst.setblocking(True)
                dst.settimeout(self.server.idle_timeout)
                try:
                    dst.sendall(data)
                except OSError:
                    return "io_error"
                finally:
                    dst.setblocking(False)
                    dst.settimeout(None)
        return "ok"


def main():
    port = int(os.environ.get("EGRESS_PORT", "8080"))
    host = os.environ.get("EGRESS_HOST", "0.0.0.0")
    server = make_server(
        host,
        port,
        policy_path=os.environ.get("EGRESS_POLICY", "/policy/policy.json"),
        log_path=os.environ.get("EGRESS_LOG", "/policy/egress.jsonl"),
        max_bytes=int(os.environ.get("EGRESS_MAX_BYTES", DEFAULT_MAX_BYTES)),
        max_conn=int(os.environ.get("EGRESS_MAX_CONN", DEFAULT_MAX_CONN)),
        connect_timeout=float(os.environ.get("EGRESS_CONNECT_TIMEOUT", CONNECT_TIMEOUT)),
        idle_timeout=float(os.environ.get("EGRESS_IDLE_TIMEOUT", IDLE_TIMEOUT)),
    )
    print(f"egress proxy listening on {host}:{port}", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

"""Explicit jobs: fixed-source reading and offline code on a separate gVisor service."""

from pathlib import Path
from uuid import uuid4
import os, json, re, socket, time, ipaddress
from urllib.parse import urlsplit
import httpx
from bs4 import BeautifulSoup


class JobError(Exception):
    pass


def sources():
    out = {}
    for pair in os.getenv("PUBLIC_SOURCES", "").split("|"):
        alias, _, url = pair.partition("=")
        if not re.fullmatch("[a-zA-Z0-9_-]{1,32}", alias):
            continue
        u = urlsplit(url)
        if (
            u.scheme != "https"
            or not u.hostname
            or u.port not in (None, 443)
            or u.username is not None
            or u.query
            or u.fragment
        ):
            continue
        out[alias] = url
    return out


def read_page(alias):
    url = sources().get(alias)
    if not url:
        raise JobError("No source with that name. Check the list in Studio.")
    host = urlsplit(url).hostname
    try:
        ips = [
            ipaddress.ip_address(a[4][0])
            for a in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        ]
        if not ips or any(not ip.is_global or ip.is_multicast for ip in ips):
            raise ValueError()
        ip = next((i for i in ips if i.version == 4), ips[0])
        target = httpx.URL(url).copy_with(host=str(ip))
        with httpx.Client(
            trust_env=False, timeout=12, follow_redirects=False
        ) as client:
            with client.stream(
                "GET",
                target,
                headers={"Host": host, "Accept-Encoding": "identity"},
                extensions={"sni_hostname": host},
            ) as r:
                r.raise_for_status()
                if r.headers.get(
                    "content-encoding", "identity"
                ) != "identity" or r.headers.get("content-type", "").split(";")[
                    0
                ] not in (
                    "text/html",
                    "application/xhtml+xml",
                    "text/plain",
                    "application/atom+xml",
                    "application/rss+xml",
                    "application/xml",
                    "text/xml",
                ):
                    raise ValueError()
                data = bytearray()
                for block in r.iter_raw(8192):
                    data.extend(block)
                    if len(data) > 2000000:
                        raise ValueError()
        soup = BeautifulSoup(bytes(data), "html.parser")
        for tag in soup.select(
            "script, style, iframe, form, svg, nav, footer, noscript"
        ):
            tag.decompose()
        content = " ".join(
            (soup.find("article") or soup.find("main") or soup).stripped_strings
        )[:18000]
        if not content:
            raise ValueError()
        return url, content
    except Exception:
        raise JobError(
            "Could not read the source. A direct public HTTPS URL of a static page or RSS feed without redirects is required."
        ) from None


def compute(language, code, *, db=None, chat_id=None, job_id=None):
    if os.getenv("ENABLE_COMPUTE") != "1":
        raise JobError("The compute container is disabled.")
    if language not in ("python", "js", "sh") or not db or not chat_id or not job_id:
        raise JobError("A task from the selected chat is required.")
    import lab
    from pydantic import ValidationError

    try:
        rc, message = lab.execute(db, chat_id, job_id, language, code)
    except ValidationError:
        raise JobError("Provide code up to 64 KiB on the next line.") from None
    except Exception:
        raise JobError("Could not get a response from the isolated environment.") from None
    if rc:
        raise JobError(message)
    return message

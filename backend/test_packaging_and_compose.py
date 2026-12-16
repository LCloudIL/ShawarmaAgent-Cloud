"""Regression guards: every backend 3rd-party import is in requirements.txt, and all critical env vars are wired in compose."""

import ast
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"

# Import top-level name -> normalized package name in requirements.txt
IMPORT_TO_PKG = {
    "PIL": "pillow",
    "bs4": "beautifulsoup4",
    "yaml": "pyyaml",
    "py_vapid": "pywebpush",  # transitive dependency of pywebpush
    "starlette": "fastapi",   # transitive dependency of fastapi
    "pydantic": "fastapi",    # transitive dependency of fastapi
    "redis": "celery",        # installed via celery[redis]
}

STDLIB_EXTRA = {
    "__future__", "argparse", "ast", "asyncio", "base64", "collections",
    "concurrent", "contextlib", "csv", "dataclasses", "datetime", "decimal",
    "errno", "functools", "getpass", "hashlib", "hmac", "http", "importlib",
    "io", "ipaddress", "json", "logging", "math", "operator", "os", "pathlib",
    "posixpath", "re", "resource", "secrets", "shutil", "signal", "socket",
    "stat", "statistics", "struct", "subprocess", "sys", "tempfile",
    "threading", "time", "typing", "unicodedata", "unittest", "urllib",
    "uuid", "warnings", "xml", "zipfile", "zoneinfo",
}


def test_all_backend_imports_present_in_requirements():
    req_text = (BACKEND / "requirements.txt").read_text(encoding="utf-8")
    declared = set()
    for line in req_text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        pkg = re.split(r"[\[<>=!~ ]", line, maxsplit=1)[0].strip().lower()
        if pkg:
            declared.add(pkg)

    assert "pyyaml" in declared, "PyYAML must be declared in backend/requirements.txt"

    local_mods = {p.stem for p in BACKEND.glob("*.py")}
    stdlib = set(getattr(sys, "stdlib_module_names", ())) | STDLIB_EXTRA

    missing = []
    for py in sorted(BACKEND.glob("*.py")):
        if py.name.startswith(("test_", "check_", "rc6_ui", "vault_ui", "muse_ui", "cloud_ui")):
            continue
        tree = ast.parse(py.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            mods = []
            if isinstance(node, ast.Import):
                mods = [a.name.split(".")[0] for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                mods = [node.module.split(".")[0]]
            for top in mods:
                if top in local_mods or top in stdlib:
                    continue
                pkg = IMPORT_TO_PKG.get(top, top).lower()
                if pkg not in declared:
                    missing.append(f"{py.name}: import {top} (missing {pkg})")
    assert not missing, "Missing packages in requirements.txt:\n" + "\n".join(missing)


def test_compose_wires_all_browser_and_runtime_env_vars():
    base = yaml.safe_load((ROOT / "compose.yaml").read_text(encoding="utf-8"))
    browser = yaml.safe_load((ROOT / "browser.yaml").read_text(encoding="utf-8"))

    for svc in ("api", "worker", "beat"):
        env = base["services"][svc]["environment"]
        for key in (
            "BROWSER_POLICY",
            "BROWSER_HOSTS",
            "BROWSER_MANUAL_TIMEOUT_SEC",
            "BROWSER_MANUAL_IDLE_SEC",
            "ALLOW_LOCAL_MCP",
            "AI_STREAM",
        ):
            assert key in env, f"{key} missing from compose.yaml services.{svc}.environment"

    for svc in ("api", "worker"):
        benv = browser["services"][svc]["environment"]
        assert benv.get("ENABLE_BROWSER") == "1"
        for key in ("BROWSER_POLICY", "BROWSER_MANUAL_TIMEOUT_SEC", "BROWSER_MANUAL_IDLE_SEC"):
            assert key in benv, f"{key} missing from browser.yaml services.{svc}.environment"

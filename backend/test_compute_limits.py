"""Regression tests for RC5 Stage 1: compute limits, thread caps, ENOMEM/EAGAIN handling, monitor warnings."""

import errno
import importlib.util
import os
import re
from pathlib import Path
from unittest.mock import patch

import yaml

import monitor

ROOT = Path(__file__).resolve().parents[1]


def _parse_mem_mb(value: str) -> int:
    # Handle "${RUNNER_MEM:-512m}" or raw "512m" / "1g"
    m = re.search(r"([0-9]+)([mMgG])", str(value))
    assert m, f"Unexpected mem_limit value: {value}"
    return int(m.group(1)) * (1024 if m.group(2).lower() == "g" else 1)


def _parse_pids(value) -> int:
    m = re.search(r"([0-9]+)", str(value))
    assert m, f"Unexpected pids_limit value: {value}"
    return int(m.group(1))


def test_compute_yaml_safe_limits():
    cfg = yaml.safe_load((ROOT / "compute.yaml").read_text(encoding="utf-8"))
    runner = cfg["services"]["runner"]
    assert runner["runtime"] == "runsc"
    assert "network_mode" not in runner  # RC4: internal egress_net only
    assert runner["networks"] == ["egress_net"]
    assert runner["read_only"] is True
    assert _parse_pids(runner["pids_limit"]) >= 64
    assert _parse_pids(runner["pids_limit"]) == 128
    assert _parse_mem_mb(runner["mem_limit"]) >= 512


def test_runner_serve_thread_caps_and_resource_error():
    spec = importlib.util.spec_from_file_location("runner_serve", ROOT / "runner/serve.py")
    serve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(serve)
    src = (ROOT / "runner/serve.py").read_text(encoding="utf-8")
    for var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        assert f'"{var}": "1"' in src
    assert "RLIMIT_NPROC" in src
    assert "Недостаточно ресурсов песочницы" in src

    # Simulate OSError(ENOMEM) inside serve()
    import json, tempfile

    with tempfile.TemporaryDirectory() as tmp:
        token = "a" * 32
        job_path = Path(tmp) / f"{token}.job"
        job_path.write_text(json.dumps({"id": token, "protocol": 2, "language": "python", "code": "print(1)", "inputs": {}, "outputs": []}))
        root = os.open(tmp, os.O_DIRECTORY | os.O_RDONLY)
        try:
            with (
                patch.object(serve, "read_regular", return_value=job_path.read_bytes()),
                patch.object(serve, "run", side_effect=OSError(errno.ENOMEM, "Cannot allocate memory")),
                patch.object(os, "fchown"),
            ):
                serve.serve(root)
            res = json.loads((Path(tmp) / f"{token}.result").read_text(encoding="utf-8"))
            assert res["exit"] == 125
            assert "RUNNER_PIDS" in res["output"]
            assert "Cannot allocate memory" not in res["output"]
        finally:
            os.close(root)


def test_monitor_warns_on_missing_enable_flags(monkeypatch):
    monkeypatch.delenv("ENABLE_BROWSER", raising=False)
    monkeypatch.delenv("ENABLE_COMPUTE", raising=False)
    orig_is_dir = Path.is_dir

    def fake_is_dir(self):
        if str(self) in ("/pilot", "/ipc"):
            return True
        return orig_is_dir(self)

    with patch.object(Path, "is_dir", fake_is_dir):
        w = monitor.warnings()
    assert len(w) == 2
    assert any("ENABLE_BROWSER" in x and "./cloud.sh up" in x for x in w)
    assert any("ENABLE_COMPUTE" in x and "./cloud.sh up" in x for x in w)

    monkeypatch.setenv("ENABLE_BROWSER", "1")
    monkeypatch.setenv("ENABLE_COMPUTE", "1")
    with patch.object(Path, "is_dir", fake_is_dir):
        assert monitor.warnings() == []

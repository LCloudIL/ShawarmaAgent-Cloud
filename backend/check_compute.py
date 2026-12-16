"""Operator-only functional check from the worker on an idle, disposable runsc test host.
Never starts a program directly in the API or worker. Never writes to user data.
"""

import base64
import os
import sys
import lab
import inbox


def verify():
    if os.getenv("ENABLE_COMPUTE") != "1" or not os.path.ismount("/ipc"):
        raise SystemExit(
            "Requires the separate compute profile and its mounted IPC volume."
        )
    cases = [
        ("sh", "cat input.txt > result.txt"),
        (
            "python",
            "from pathlib import Path\nimport numpy as np\nassert np.sum([1,2])==3\nPath('result.txt').write_bytes(Path('input.txt').read_bytes())",
        ),
        (
            "js",
            "const fs = require('node:fs'); fs.copyFileSync('input.txt','result.txt');",
        ),
    ]
    raw = base64.b64encode("Café 425\n".encode()).decode()
    for lang, code in cases:
        spec = dict(
            language=lang, code=code, inputs={"input.txt": raw}, outputs=["result.txt"]
        )
        rc, _, files = lab._check_reply(lab._exchange(spec), spec["outputs"])
        if rc or files.get("result.txt") != raw:
            raise SystemExit("FAIL: " + lang)
        print("PASS:", lang, flush=True)
    result = inbox.csv_recipe("Item;Price\nTea;42,50\nWater;4,25\n".encode())
    if "Total: 46.75" not in result:
        raise SystemExit("FAIL: CSV")
    print("PASS: CSV recipe", flush=True)
    # Cross both the old 8 s guest budget and 30 s worker IPC budget.
    long_job = dict(
        language="sh",
        code="sleep 31 && cat input.txt > result.txt",
        inputs={"input.txt": raw},
        outputs=["result.txt"],
        timeout_seconds=60,
    )
    reply = lab._exchange(long_job)
    rc, _, files = lab._check_reply(reply, long_job["outputs"])
    if rc or files != {"result.txt": raw} or reply.get("duration_ms", 0) < 30000:
        raise SystemExit("FAIL: extended job")
    print("PASS: extended job", reply["duration_ms"], "ms", flush=True)
    # Verify the longer limit does not carry over; omit timeout_seconds here.
    short = dict(
        language="sh",
        code="echo partial > result.txt; sleep 12",
        inputs={},
        outputs=["result.txt"],
    )
    reply = lab._exchange(short)
    rc, _, files = lab._check_reply(reply, short["outputs"])
    if rc != 124 or files or not 7900 <= reply.get("duration_ms", 0) < 12000:
        raise SystemExit("FAIL: default deadline")
    print("PASS: default deadline; no partial files", flush=True)


if __name__ == "__main__":
    if sys.argv[1:] != ["--test-stand"]:
        raise SystemExit("Only for the test stand: check_compute.py --test-stand")
    verify()

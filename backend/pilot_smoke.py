"""End-to-end queue and browser test. No outgoing network, fixtures only."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os, base64, subprocess, time
from celery.contrib.testing.worker import start_worker


def check(m, client, cid):
    def fixture(url):
        assert url == "https://fixture.example/"
        content = b"<style>button{position:absolute;left:10px;top:110px;width:120px;height:36px}</style><h1>Market</h1><button onclick=\"document.querySelector('h1').innerText='Price 42'\">Update</button>"
        return dict(
            mime="text/html", status=200, body=base64.b64encode(content).decode()
        )

    with TemporaryDirectory() as root, patch.object(
        m.pilot, "ROOT", Path(root)
    ), patch.object(m.pilot, "fetch", fixture), patch.dict(
        os.environ, ENABLE_BROWSER="1", BROWSER_HOSTS="fixture.example"
    ):
        path = "/api/pilot?chat_id=" + cid
        flow = client.post(
            path,
            json=dict(
                name="Fixture",
                url="https://fixture.example/",
                steps=[
                    dict(action="click", selector="button"),
                    dict(action="extract", selector="h1"),
                ],
            ),
        ).json()["id"]
        process = subprocess.Popen(
            ["node", "test-bridge.mjs", root],
            cwd=Path(__file__).resolve().parents[1] / "pilot",
            env={k: os.environ[k] for k in ("PATH", "HOME")},
        )
        try:
            with start_worker(
                m.celery, perform_ping_check=False, pool="solo", loglevel="ERROR"
            ):
                assert client.post(
                    "/api/jobs", json={"chat_id": cid, "prompt": "/browse " + flow}
                ).is_success
                m.dispatch.delay()
                for _ in range(125):
                    runs = client.get(path).json()["runs"]
                    if runs and runs[0]["status"] in ("done", "failed"):
                        break
                    time.sleep(0.16)
                assert (
                    runs
                    and runs[0]["status"] == "done"
                    and runs[0]["text"] == "Price 42"
                ), "Browser queue did not complete"
                assert client.get(
                    "/api/pilot/image/" + runs[0]["job_id"] + "/0"
                ).content.startswith(b"\xff\xd8")
                assert process.wait(timeout=10) == 0
                print(
                    "PASS: authenticated flow -> Redis -> worker -> broker -> real Chromium -> screenshot -> PostgreSQL"
                )
                remote = "/api/remote?chat_id=" + cid
                process = subprocess.Popen(
                    ["node", "test-bridge.mjs", root],
                    cwd=Path(__file__).resolve().parents[1] / "pilot",
                    env={k: os.environ[k] for k in ("PATH", "HOME")},
                )
                jid = client.post(
                    remote, json={"url": "https://fixture.example/"}
                ).json()["id"]
                m.dispatch.delay()
                actions = [
                    {"action": "point", "value": "40,124"},
                    {"action": "extract", "selector": "h1"},
                    None,
                ]
                cursor = 0
                for _ in range(150):
                    live = client.get(remote).json()
                    if live["status"] in ("done", "failed"):
                        break
                    if (
                        live["frame"]
                        and not live["waiting"]
                        and live["frame"]["step"] == cursor
                        and cursor < len(actions)
                    ):
                        assert live["frame"]["frame"]
                        assert client.post(
                            "/api/remote/" + jid,
                            json={"step": cursor, "next": actions[cursor]},
                        ).is_success
                        cursor += 1
                    time.sleep(0.18)
                assert live["status"] == "done" and len(live["recording"]) == 2
                assert client.get(path).json()["runs"][0]["text"] == "Price 42"
                assert process.wait(timeout=8) == 0
                print(
                    "PASS: interactive browser -> screenshot -> click -> extract -> finish -> saved recording"
                )
                # /guide stops before action one, /browse can be paused before any next step.
                for mode in ("guide", "browse"):
                    guided = client.post(
                        path,
                        json={
                            "name": "Taking over",
                            "url": "https://fixture.example/",
                            "steps": [
                                dict(action="wait", selector="button"),
                                dict(action="extract", selector="h1"),
                            ],
                        },
                    ).json()["id"]
                    process = subprocess.Popen(
                        ["node", "test-bridge.mjs", root],
                        cwd=Path(__file__).resolve().parents[1] / "pilot",
                        env={k: os.environ[k] for k in ("PATH", "HOME")},
                    )
                    assert client.post(
                        "/api/jobs",
                        json={"chat_id": cid, "prompt": "/" + mode + " " + guided},
                    ).is_success
                    jid = client.get("/api/state").json()["jobs"][0]["id"]
                    endpoint = "/api/watch/" + jid
                    m.dispatch.delay()
                    state = "watch"
                    old = None
                    for _ in range(210):
                        row = client.get(endpoint).json()
                        frame = row.get("frame")
                        if row["status"] in ("done", "failed", "cancelled"):
                            break
                        if frame and not row["waiting"]:
                            if (
                                state == "watch"
                                and not frame["manual"]
                                and mode == "browse"
                                and not row["pause"]
                            ):
                                assert client.post(
                                    endpoint, json={"mode": "pause"}
                                ).is_success
                            if state == "watch" and frame["manual"]:
                                old = frame["step"]
                                assert client.post(
                                    endpoint,
                                    json={
                                        "mode": "manual",
                                        "step": old,
                                        "next": {"action": "point", "value": "35,121"},
                                    },
                                ).is_success
                                state = "clicked"
                            elif (
                                state == "clicked"
                                and frame["manual"]
                                and frame["step"] != old
                            ):
                                assert (
                                    client.post(
                                        endpoint, json={"mode": "resume", "step": old}
                                    ).status_code
                                    == 409
                                )
                                assert client.post(
                                    endpoint,
                                    json={"mode": "resume", "step": frame["step"]},
                                ).is_success
                                state = "resumed"
                        time.sleep(0.11)
                    assert state == "resumed" and row["status"] == "done", (
                        mode,
                        state,
                        row["status"],
                    )
                    assert client.get(path).json()["runs"][0]["text"] == "Price 42"
                    assert process.wait(timeout=8) == 0
                    print(
                        "PASS:",
                        mode,
                        "-> watch -> take over -> click -> stale command rejected -> resume same tab -> extract new value",
                    )
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()

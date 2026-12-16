"""In-memory API tests. Never invoke a child process, real IPC or a database daemon."""

import base64
import io
import importlib.util
import os
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.pool import StaticPool

import extras
import lab

spec = importlib.util.spec_from_file_location(
    "lab_supervisor", Path(__file__).resolve().parent.parent / "runner" / "serve.py"
)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
BASE = "/api/lab/a"
EXCHANGE = lab._exchange
RUN = dict(
    version=0, language="python", code="  sample", inputs=[], outputs=["result.txt"]
)


def owner(req: Request):
    if not req.headers.get("x-test"):
        raise HTTPException(401)


def mock_postgres(conn, cursor, statement, parameters, context, many):
    return (
        statement.replace(" FOR UPDATE", "")
        .replace(" OFFSET 20)", " LIMIT -1 OFFSET 20)")
        .replace("now()", "CURRENT_TIMESTAMP"),
        parameters,
    )


class LabTests(unittest.TestCase):
    def setUp(self):
        self.db = create_engine(
            "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )
        self.addCleanup(self.db.dispose)
        event.listen(self.db, "before_cursor_execute", mock_postgres, retval=True)
        with self.db.begin() as c:
            c.execute(text("CREATE TABLE chats(id text PRIMARY KEY, updated text)"))
            c.execute(text("INSERT INTO chats(id) VALUES ('a'),('b')"))
            c.execute(
                text(
                    """CREATE TABLE jobs(seq integer PRIMARY KEY, id text UNIQUE, chat_id text, prompt text,
                status text DEFAULT 'queued', result text, created_at text DEFAULT CURRENT_TIMESTAMP)"""
                )
            )
            lab.init(c)
            lab.init(c)
        app = FastAPI()
        lab.install(app, self.db, owner)
        self.api = TestClient(app, headers={"x-test": "yes"})
        self.addCleanup(self.api.close)
        active = patch.dict(os.environ, ENABLE_COMPUTE="1")
        active.start()
        self.addCleanup(active.stop)
        exchange = patch.object(
            lab,
            "_exchange",
            return_value={"exit": 0, "files": {"result.txt": "Yg=="}, "output": "ok"},
        )
        self.send = exchange.start()
        self.addCleanup(exchange.stop)

    def save(self, values, version=0):
        return self.api.put(BASE, json={"files": values, "version": version})

    def change(self, jid, state, result=None):
        with self.db.begin() as c:
            c.execute(
                text("UPDATE jobs SET status=:s,result=:r WHERE id=:i"),
                {"i": jid, "r": result, "s": state},
            )

    def test_auth_disabled(self):
        for method, suffix in [
            ("GET", ""),
            ("PUT", ""),
            ("POST", "/runs"),
            ("POST", "/checkpoints"),
            ("POST", "/checkpoints/k/restore"),
            ("DELETE", "/checkpoints/k"),
            ("GET", "/runs"),
            ("GET", "/runs/id"),
        ]:
            self.assertEqual(
                self.api.request(
                    method, BASE + suffix, headers={"x-test": ""}
                ).status_code,
                401,
            )
        self.assertEqual(self.api.get("/api/lab/missing").status_code, 404)
        os.environ["ENABLE_COMPUTE"] = "0"
        with self.assertRaises(extras.JobError):
            extras.compute("python", "sample")
        self.assertFalse(self.api.get(BASE).json()["enabled"])
        self.assertEqual(self.api.post(BASE + "/runs", json=RUN).status_code, 503)
        self.assertEqual(self.save({"a": ""}).status_code, 200)
        self.send.assert_not_called()

    def test_quotas_and_names(self):
        for bad in [
            "../a",
            "..",
            "a\\b",
            "a/b",
            "/a",
            ".hidden",
            "bad\n",
            "a.",
            "a..b",
            "a" * 65,
            "a\x00",
        ]:
            self.assertEqual(self.save({bad: ""}).status_code, 422)
            self.assertEqual(
                self.api.post(
                    BASE + "/runs", json=dict(RUN, outputs=[bad])
                ).status_code,
                422,
            )
            with self.assertRaises(ValueError):
                runner.validate(
                    dict(RUN, id="x", protocol=2, inputs={}, outputs=[bad]), "x"
                )
        block = base64.b64encode(b"x" * 65536).decode()
        for files in [
            {"file": "!!"},
            {"file": block + "x"},
            {str(i): block for i in range(5)},
            {str(i): "" for i in range(17)},
        ]:
            self.assertEqual(self.save(files).status_code, 422)
        for args in [
            dict(language="other"),
            dict(outputs=["a", "a"]),
            dict(inputs=["missing"]),
            dict(code="x" * 66000),
        ]:
            self.assertEqual(
                self.api.post(BASE + "/runs", json=dict(RUN, **args)).status_code, 422
            )
        self.assertEqual(self.save({"\u0442\u0430\u0431\u043b\u0438\u0446\u0430.csv": block}).status_code, 200)
        self.assertEqual(self.save({}).status_code, 409)
        self.assertEqual(self.api.post(BASE + "/runs", json=RUN).status_code, 409)

    def test_snapshot_and_history(self):
        self.save({"data": "YQ==", "other": "Yw=="})
        self.assertEqual(self.api.get("/api/lab/b").json()["files"], {})
        response = self.api.post(
            BASE + "/runs", json=dict(RUN, version=1, inputs=["data"])
        )
        self.assertEqual(response.status_code, 202)
        jid = response.json()["id"]
        self.save({"data": "ZA=="}, 1)
        self.assertEqual(self.api.get("/api/lab/b/runs/" + jid).status_code, 404)
        self.change(jid, "running")
        with self.assertRaises(extras.JobError):
            extras.compute("python", "", db=self.db, chat_id="b", job_id=jid)
        answer = extras.compute("python", "", db=self.db, chat_id="a", job_id=jid)
        self.assertIn("result.txt", answer)
        with self.assertRaises(extras.JobError):
            extras.compute("python", "", db=self.db, chat_id="a", job_id=jid)
        self.send.assert_called_once_with(
            dict(
                code="  sample",
                language="python",
                inputs={"data": "YQ=="},
                outputs=["result.txt"],
            )
        )
        self.change(jid, "done", answer)
        self.assertEqual(self.api.get(BASE + "/runs").json()[0]["status"], "done")
        snapshot = self.api.get(BASE + "/runs/" + jid).json()
        self.assertEqual(snapshot["inputs"], {"data": "YQ=="})
        self.assertEqual(snapshot["artifacts"], {"result.txt": "Yg=="})
        self.assertEqual(self.api.get(BASE).json()["files"], {"data": "ZA=="})

    def test_slash_never_mounts_files(self):
        self.save({"private": "YQ=="})
        self.send.return_value = {"exit": 1, "output": "failed", "files": {}}
        with self.db.begin() as c:
            c.execute(
                text("INSERT INTO jobs(id,chat_id,status) VALUES('j','a','running')")
            )
        with self.assertRaisesRegex(extras.JobError, "failed"):
            extras.compute("sh", "sample", db=self.db, chat_id="a", job_id="j")
        self.send.assert_called_once_with(
            dict(language="sh", code="sample", inputs={}, outputs=[])
        )

    def test_cancel_and_queue(self):
        def cancel(payload):
            self.change(jid, "cancelled")
            return {"exit": 0, "files": {"result.txt": "YQ=="}, "output": ""}

        jid = self.api.post(BASE + "/runs", json=RUN).json()["id"]
        self.change(jid, "running")
        self.send.side_effect = cancel
        with self.assertRaises(extras.JobError):
            extras.compute("python", "", db=self.db, chat_id="a", job_id=jid)
        self.assertEqual(self.api.get(BASE + "/runs/" + jid).json()["artifacts"], {})
        for _ in range(3):
            self.assertEqual(self.api.post(BASE + "/runs", json=RUN).status_code, 202)
        self.assertEqual(self.api.post(BASE + "/runs", json=RUN).status_code, 409)

    def test_spool_mismatched_response(self):
        stub = SimpleNamespace(st_mode=stat.S_IFREG, st_uid=0, st_nlink=1, st_size=27)
        with patch.object(lab, "os") as ipc:
            ipc.O_RDONLY, ipc.O_DIRECTORY, ipc.O_NOFOLLOW = 0, 1, 2
            ipc.O_WRONLY, ipc.O_CREAT, ipc.O_EXCL, ipc.O_NONBLOCK = 4, 8, 16, 32
            ipc.open.side_effect = [90, 91, 92]
            ipc.fdopen.side_effect = [
                io.BytesIO(),
                io.BytesIO(b'{"id":"other","protocol":2}'),
            ]
            ipc.fstat.return_value = stub
            with self.assertRaisesRegex(ValueError, "Invalid response"):
                EXCHANGE({"language": "js"})
            ipc.rename.assert_called_once()
            self.assertEqual(ipc.unlink.call_count, 3)
            ipc.close.assert_called_once_with(90)

    def test_bounded_deadlines_at_all_boundaries(self):
        spec = dict(RUN, id="test", protocol=2, inputs={})
        for seconds in [None, False, True, 8.0, "60", -1, 0, 9, 61, 121, 9999999]:
            self.assertEqual(
                self.api.post(
                    BASE + "/runs", json=dict(RUN, timeout_seconds=seconds)
                ).status_code,
                422,
            )
            with self.assertRaises(ValueError):
                runner.validate(dict(spec, timeout_seconds=seconds), "test")
            with patch.object(lab, "os") as ipc, self.assertRaises(ValueError):
                EXCHANGE(dict(spec, timeout_seconds=seconds))
            ipc.open.assert_not_called()
        self.assertEqual(runner.validate(spec, "test")[-1], 8)
        for seconds, cpu in [(8, 6), (60, 55), (120, 115)]:
            body = dict(spec, timeout_seconds=seconds)
            self.assertEqual(runner.validate(body, "test")[-1], seconds)
            with patch.object(runner.resource, "setrlimit") as apply:
                runner.restrict(seconds)
                apply.assert_any_call(runner.resource.RLIMIT_CPU, (cpu, cpu))
                apply.assert_any_call(runner.resource.RLIMIT_FSIZE, (65536, 65536))
            deadline = seconds + runner.CLAIM_WINDOW + 3
            with patch.object(lab, "os") as ipc, patch.object(lab, "time") as clock:
                ipc.open.side_effect = [
                    90,
                    91,
                    FileNotFoundError(),
                    FileNotFoundError(),
                ]
                ipc.fdopen.return_value = io.BytesIO()
                clock.monotonic.side_effect = [0, 0, deadline - 0.1, deadline]
                with self.assertRaises(TimeoutError):
                    EXCHANGE(body)
                self.assertEqual(clock.sleep.call_count, 2)
                self.assertEqual(ipc.unlink.call_count, 3)
        self.send.assert_not_called()

    def test_history_retention(self):
        for i in range(23):
            jid = self.api.post(BASE + "/runs", json=RUN).json()["id"]
            self.change(jid, "cancelled")
        self.assertEqual(len(self.api.get(BASE + "/runs").json()), 21)
        with self.db.connect() as c:
            self.assertEqual(c.execute(text("SELECT count(*) FROM jobs")).scalar(), 23)

    def test_reject_foreign_outputs_and_links(self):
        for files in [{"extra": ""}, {"../bad": ""}, {"result.txt": "AA!"}]:
            with self.assertRaises(ValueError):
                lab._check_reply(
                    {"exit": 0, "output": "", "files": files}, RUN["outputs"]
                )
        for mode, links in [
            (stat.S_IFLNK, 1),
            (stat.S_IFREG, 2),
            (stat.S_IFIFO, 1),
            (stat.S_IFDIR, 1),
        ]:
            fake = SimpleNamespace(
                st_mode=mode, st_nlink=links, st_uid=runner.USER, st_size=1
            )
            with patch.object(runner.os, "stat", return_value=fake), patch.object(
                runner.os, "open"
            ) as op:
                self.assertEqual(runner.collect(9, ["file"]), {})
                op.assert_not_called()


if __name__ == "__main__":
    unittest.main()

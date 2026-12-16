"""Temporary PostgreSQL; the only runner boundary is a mock, never a shell."""

import os
from concurrent.futures import ThreadPoolExecutor
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest import TestCase
from unittest.mock import patch

import pgserver
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

import lab
from lab import q

BASE = "/api/lab/a"
CMD = dict(
    language="sh",
    code="cat data > next",
    version=1,
    inputs=["data"],
    outputs=["next", "other"],
    sync=["next"],
)


class SessionTests(TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            q(c, "CREATE TABLE chats(id text PRIMARY KEY, updated timestamptz)")
            q(
                c,
                """CREATE TABLE jobs(seq bigserial, id text PRIMARY KEY,
               chat_id text REFERENCES chats(id) ON DELETE CASCADE, prompt text,
               status text DEFAULT 'queued', result text, created_at timestamptz DEFAULT now())""",
            )
            lab.init(c)
            lab.init(c)

    def setUp(self):
        with self.db.begin() as c:
            q(c, "DELETE FROM chats")
            q(c, "INSERT INTO chats(id) VALUES ('a'),('b')")
        app = FastAPI()
        lab.install(app, self.db, lambda: True)
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        active = patch.dict(os.environ, ENABLE_COMPUTE="1")
        active.start()
        self.addCleanup(active.stop)
        exchange = patch.object(
            lab,
            "_exchange",
            return_value={
                "exit": 0,
                "files": {"next": "YQ==", "other": ""},
                "output": "ok",
            },
        )
        self.send = exchange.start()
        self.addCleanup(exchange.stop)
        self.original = {"data": "YQ==", "private": "Yg=="}
        self.assertEqual(
            self.api.put(BASE, json=dict(files=self.original, version=0)).status_code,
            200,
        )

    def run_command(self, **changes):
        res = self.api.post(BASE + "/runs", json=dict(CMD, **changes))
        self.assertEqual(res.status_code, 202)
        jid = res.json()["id"]
        with self.db.begin() as c:
            q(c, "UPDATE jobs SET status='running' WHERE id=:jid", jid=jid)
        lab.execute(self.db, "a", jid, "sh", "")
        return jid

    def finish(self, jid, state="done", barrier=None):
        with self.db.begin() as c:
            q(c, "UPDATE jobs SET status=:s WHERE id=:jid", s=state, jid=jid)
            if barrier:
                barrier.wait(timeout=5)
            lab.finalize(c, "a", jid, state)

    def detail(self, jid):
        return self.api.get(BASE + "/runs/" + jid).json()

    def test_persistence_across_invocations_and_rollback(self):
        jid = self.run_command()
        self.send.assert_called_once_with(
            dict(
                language="sh",
                code=CMD["code"],
                inputs={"data": "YQ=="},
                outputs=CMD["outputs"],
            )
        )
        self.assertEqual(self.detail(jid)["sync_status"], "pending")
        with self.db.connect() as c:
            q(c, "UPDATE jobs SET status='done' WHERE id=:jid", jid=jid)
            lab.finalize(c, "a", jid, "done")
            self.assertEqual(lab._space(c, "a")["version"], 2)
            c.rollback()
        self.assertEqual(self.api.get(BASE).json()["files"], self.original)
        self.finish(jid)
        with self.db.begin() as c:
            lab.finalize(c, "a", jid, "done")
        self.db.dispose()  # reconnect, no process/session state involved
        self.assertEqual(
            self.api.get(BASE).json()["files"], dict(self.original, next="YQ==")
        )
        self.assertEqual(self.api.get("/api/lab/b").json()["files"], {})
        row = self.detail(jid)
        self.assertEqual(
            (row["code"], row["sync"], row["sync_version"], row["sync_status"]),
            (CMD["code"], ["next"], 1, "saved"),
        )
        self.assertEqual(row["artifacts"], {"next": "YQ==", "other": ""})
        self.send.return_value = {"exit": 0, "files": {}, "output": "a"}
        self.finish(
            self.run_command(
                version=2, inputs=["next"], code="cat next", outputs=[], sync=[]
            )
        )
        self.assertEqual(self.send.call_args.args[0]["inputs"], {"next": "YQ=="})
        self.assertEqual(self.api.get(BASE).json()["version"], 2)

    def test_racing_writers(self):
        first = self.run_command()
        self.send.return_value["files"]["next"] = "Yg=="
        second = self.run_command()
        barrier = Barrier(2)
        with ThreadPoolExecutor(2) as pool:
            results = [
                pool.submit(self.finish, jid, barrier=barrier)
                for jid in (first, second)
            ]
            for result in results:
                result.result(timeout=10)
        rows = self.api.get(BASE + "/runs").json()
        self.assertCountEqual([r["sync_status"] for r in rows], ["saved", "conflict"])
        winner = next(r["id"] for r in rows if r["sync_status"] == "saved")
        self.assertEqual(
            self.api.get(BASE).json()["files"]["next"],
            "YQ==" if winner == first else "Yg==",
        )
        self.assertEqual(self.api.get(BASE).json()["version"], 2)

    def test_edit_conflict_and_journal(self):
        jid = self.run_command()
        current = {"next": "ZA=="}
        self.api.put(BASE, json=dict(version=1, files=current)).raise_for_status()
        self.finish(jid)
        self.assertEqual(self.detail(jid)["sync_status"], "conflict")
        self.assertEqual(self.detail(jid)["artifacts"]["next"], "YQ==")
        self.assertEqual(self.api.get(BASE).json()["files"], current)

    def test_cancelled_after_runner_and_failed(self):
        for state in ("cancelled", "failed"):
            jid = self.run_command()
            self.finish(jid, state)
            with self.db.begin() as c:
                lab.finalize(
                    c, "a", jid, "done"
                )  # stale callback must also fail closed
            self.assertEqual(self.detail(jid)["sync_status"], "skipped")
            self.assertFalse(self.detail(jid)["artifacts"])
        self.assertEqual(self.api.get(BASE).json()["files"], self.original)

    def test_invalid_selection_missing_and_quota(self):
        for bad in [["absent"], ["next", "next"], ["../next"], True]:
            self.assertEqual(
                self.api.post(BASE + "/runs", json=dict(CMD, sync=bad)).status_code, 422
            )
        self.send.return_value["files"] = {"next": "YQ=="}
        jid = self.run_command(sync=["next", "other"])
        self.finish(jid)
        self.assertEqual(self.detail(jid)["sync_status"], "missing")
        self.assertEqual(self.api.get(BASE).json()["files"], self.original)
        full = {**self.original, **{str(i): "" for i in range(14)}}
        self.api.put(BASE, json=dict(version=1, files=full)).raise_for_status()
        jid = self.run_command(version=2)
        self.finish(jid)
        self.assertEqual(self.detail(jid)["sync_status"], "limit")
        self.assertEqual(self.api.get(BASE).json()["files"], full)

    def test_long_run_metrics_and_immutable_snapshot(self):
        def exchange(spec):
            self.assertEqual(spec["timeout_seconds"], 120)
            self.assertEqual(spec["inputs"], {"data": "YQ=="})
            item = self.api.get(BASE + "/runs").json()[0]
            self.assertEqual(item["status"], "running")
            self.assertEqual(item["timeout_seconds"], 120)
            self.assertGreaterEqual(item["elapsed_ms"], 0)
            self.assertIsNone(item["duration_ms"])
            return dict(exit=124, files={}, output="timeout", duration_ms=120003)

        self.send.side_effect = exchange
        jid = self.run_command(timeout_seconds=120)
        self.finish(jid, "failed")
        self.db.dispose()
        item = self.detail(jid)
        self.assertEqual(item["exit_code"], 124)
        self.assertEqual(item["sync_status"], "skipped")
        self.assertEqual(item["duration_ms"], 120003)
        self.assertEqual(item["timeout_seconds"], 120)
        self.assertIsNone(item["elapsed_ms"])
        self.assertEqual(self.api.get(BASE).json()["files"], self.original)

    def test_checkpoint_reconnect_restore_conflicts_and_isolation(self):
        path = BASE + "/checkpoints"
        point = dict(version=1, name="Example-1")
        res = self.api.post(path, json=point)
        self.assertEqual(res.status_code, 201)
        key = res.json()[0]["id"]
        self.assertEqual(
            self.api.post(path, json=dict(point, name="example-1")).status_code, 409
        )
        self.assertEqual(
            self.api.post(path, json=dict(point, name="../bad")).status_code, 422
        )
        self.assertEqual(
            self.api.post(path, json=dict(point, files={})).status_code, 422
        )
        self.api.put(
            BASE, json=dict(version=1, files={"data": "ZA=="})
        ).raise_for_status()
        self.db.dispose()
        with self.db.begin() as c:
            lab.init(c)
        fresh = FastAPI()
        lab.install(fresh, self.db, lambda: True)
        with TestClient(fresh) as api:
            restored = api.get(BASE).json()["checkpoints"][0]
            self.assertCountEqual(restored["names"], self.original)
            self.assertEqual(restored["id"], key)
            self.assertEqual(api.get("/api/lab/b").json()["checkpoints"], [])
            url = path + "/" + key
            foreign = url.replace("/a/", "/b/")
            self.assertEqual(
                api.post(foreign + "/restore", json={"version": 0}).status_code, 404
            )
            self.assertEqual(
                api.request("DELETE", foreign, json={"version": 0}).status_code, 404
            )
            self.assertEqual(
                api.post(url + "/restore", json={"version": 1}).status_code, 409
            )
            self.assertEqual(
                api.request("DELETE", url, json={"version": 1}).status_code, 409
            )
            self.assertEqual(
                api.post(path, json=dict(version=1, name="stale")).status_code, 409
            )
            jid = self.run_command(version=2, timeout_seconds=60)
            self.assertEqual(self.send.call_args.args[0]["timeout_seconds"], 60)
            self.assertEqual(self.send.call_args.args[0]["inputs"], {"data": "ZA=="})
            with patch.dict(os.environ, ENABLE_COMPUTE="0"):
                saved = api.post(url + "/restore", json={"version": 2}).json()
                self.assertEqual(saved["files"], self.original)
                self.assertEqual(saved["version"], 3)
                self.assertEqual(
                    api.post(url + "/restore", json={"version": 2}).status_code, 409
                )
            self.finish(jid)
            self.assertEqual(self.detail(jid)["sync_status"], "conflict")
            self.assertEqual(api.get(BASE).json()["files"], self.original)
            self.assertEqual(api.request("DELETE", url, json={"version": 3}).json(), [])
            new_key = api.post(path, json=dict(point, version=3)).json()[0]["id"]
            self.assertNotEqual(new_key, key)
            self.assertEqual(
                api.post(url + "/restore", json={"version": 3}).status_code, 404
            )
            self.assertEqual(api.get(BASE).json()["version"], 3)
        self.send.assert_called_once()

    def test_checkpoint_quota_race_and_cleanup(self):
        path = BASE + "/checkpoints"

        def capture(i):
            return self.api.post(path, json=dict(version=1, name=f"v{i}")).status_code

        with ThreadPoolExecutor(3) as pool:
            results = list(pool.map(capture, range(10)))
        self.assertCountEqual(results, [201] * 8 + [409] * 2)
        self.assertEqual(len(self.api.get(BASE).json()["checkpoints"]), 8)
        with self.db.begin() as c:
            q(c, "DELETE FROM chats WHERE id='a'")
            self.assertEqual(q(c, "SELECT count(*) FROM lab_checkpoints").scalar(), 0)
        self.send.assert_not_called()

"""Only disposable PostgreSQL and mock tool boundaries. No user commands executed."""

from concurrent.futures import ThreadPoolExecutor
import base64, json, os, unittest
from unittest.mock import patch
from types import SimpleNamespace
import test_missions as base, missions, mission_actions as ma, watch, pilot, lab, provider
from spaces import query as q


class ActionCase(unittest.TestCase):
    setUpClass = classmethod(base.Missions.setUpClass.__func__)
    state = base.Missions.state
    answer = base.Missions.answer
    action = base.Missions.action
    start = base.Missions.start
    pending = base.Missions.pending

    def setUp(self):
        self.enter = patch.dict(
            os.environ,
            ENABLE_COMPUTE="1",
            ENABLE_BROWSER="1",
            BROWSER_HOSTS="fixture.example",
        )
        self.enter.start()
        self.addCleanup(self.enter.stop)
        base.Missions.setUp(self)
        with self.db.begin() as c:
            q(c, "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS seq bigserial")
            pilot.init(c)
            watch.init(c)
        self.cmd = dict(
            tool="linux",
            language="python",
            code="print(42)",
            inputs=[],
            outputs=["report.txt"],
        )
        self.flow = dict(
            tool="browser",
            url="https://fixture.example/",
            steps=[dict(action="extract", selector="h1")],
        )

    def submit(self, tool="linux", **kw):
        self.start(tools=[tool], **kw)
        self.answer(self.plan)
        self.action("approve", steps=self.state()["steps"])

    def propose(self):
        self.submit()
        self.answer(json.dumps(self.cmd))
        self.assertEqual(self.state()["status"], "tool_review")
        self.assertIsNone(self.pending())
        return self.state()["proposal"]["id"]

    def test_reject_and_revise(self):
        pid = self.propose()
        self.action("allow", 409, proposal_id=pid)
        self.action("allow", 409, proposal_id="f" * 32, consent=True)
        self.action("deny", proposal_id=pid)
        self.assertEqual(self.state()["status"], "paused")
        self.action("allow", 409, proposal_id=pid, consent=True)
        self.assertIsNone(self.pending())
        self.action("resume")
        self.answer("Текст вместо команды")
        self.assertEqual(self.state()["status"], "running")

    def test_single_claim_and_immutable_inputs(self):
        doc = self.ui.post(
            "/api/drive/a/files", json=dict(name="scan.txt", text="Исходник")
        ).json()
        self.submit(files=[doc["id"]])
        self.cmd["inputs"] = ["doc1.txt"]
        self.answer(json.dumps(self.cmd))
        self.ui.put(
            "/api/drive/a/files/" + doc["id"],
            json=dict(text="изменение", rev=doc["rev"]),
        )
        m = self.state()
        body = dict(
            action="allow",
            consent=True,
            revision=m["revision"],
            proposal_id=m["proposal"]["id"],
        )

        def post(_):
            return self.ui.post(self.url + "/" + self.mid, json=body).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(post, range(2))), [200, 409])
        job = self.pending()
        self.assertIsNotNone(job)

        def run(p):
            self.assertEqual(p["code"], "print(42)")
            self.assertEqual(list(p["inputs"]), ["doc1.txt"])
            self.assertEqual(
                base64.b64decode(p["inputs"]["doc1.txt"]).decode(), "Исходник"
            )
            self.assertEqual(p["outputs"], ["report.txt"])
            return {"exit": 0, "output": "42", "files": {"report.txt": "NDI="}}

        with patch.object(lab, "_exchange", side_effect=run) as ex, patch.object(
            provider, "generate"
        ) as ai:
            missions.execute(self.db, job)
            missions.execute(self.db, job)
            ex.assert_called_once()
            ai.assert_not_called()
        self.assertEqual(self.state()["runs"][0]["status"], "done")
        self.assertIn("42", self.answer("Итог"))
        self.assertEqual(self.state()["calls"], 3)
        self.assertEqual(self.ui.get("/api/lab/a").json()["files"], {})

    def test_expiry_before_decision(self):
        pid = self.propose()
        with self.db.begin() as c:
            q(c, "UPDATE mission_actions SET expires=now()-interval '1 second'")
        self.action("allow", 409, proposal_id=pid, consent=True)
        self.assertIsNone(self.pending())
        self.assertEqual(self.state()["status"], "paused")

    def test_expiry_in_queue(self):
        pid = self.propose()
        self.action("allow", proposal_id=pid, consent=True)
        with self.db.begin() as c:
            q(c, "UPDATE mission_actions SET expires=now()-interval '1 second'")
        with patch.object(lab, "_exchange") as ex:
            missions.execute(self.db, self.pending())
            ex.assert_not_called()
        self.assertEqual(self.state()["status"], "failed")
        self.action("retry")
        self.answer("Новый шаг")
        self.assertEqual(len(self.state()["runs"]), 1)

    def test_disabled_scope(self):
        m = SimpleNamespace(
            tools=["linux", "browser"], results=[], steps=["A", "B"], snapshots=[]
        )
        for obj in [
            dict(self.cmd, inputs=["unknown.txt"]),
            dict(self.cmd, tool="other"),
            dict(self.cmd, extra=True),
            dict(self.cmd, code="\u202etest"),
            dict(self.flow, url="https://other.example/"),
            dict(self.flow, steps=[dict(action="fill", selector="input")]),
            dict(self.flow, steps=[]),
        ]:
            with self.assertRaises(ValueError):
                ma.validate(m, obj)
        self.submit("browser")
        self.answer(json.dumps(self.cmd))
        self.assertEqual(self.state()["status"], "failed")
        self.assertEqual(self.state()["runs"], [])

    def test_cancel_running(self):
        pid = self.propose()
        self.action("allow", proposal_id=pid, consent=True)

        def late(_):
            self.action("cancel")
            return dict(exit=0, output="late", files={})

        with patch.object(lab, "_exchange", side_effect=late):
            missions.execute(self.db, self.pending())
        self.assertEqual(self.state()["status"], "cancelled")
        self.assertIsNone(self.pending())
        self.assertFalse(self.state()["results"])

    def test_browser_start_paused(self):
        self.submit("browser")
        self.answer(json.dumps(self.flow))
        pid = self.state()["proposal"]["id"]
        self.action("allow", proposal_id=pid, consent=True, guide=True)
        with self.db.connect() as c:
            self.assertTrue(q(c, "select pause from pilot_watch").scalar())
        job = self.pending()
        job = SimpleNamespace(
            id=job.id, chat_id=job.chat_id, prompt="/mission browser · test"
        )
        with patch.object(
            pilot, "render", return_value=dict(text="42", error="", images=[], log=[])
        ) as render:
            missions.execute(self.db, job)
            render.assert_called_once()
        self.assertIn("42", self.state()["results"][0])
        self.assertEqual(self.state()["calls"], 2)

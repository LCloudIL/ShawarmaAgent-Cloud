"""Disposable PostgreSQL; the only HTTPS transport is mocked in every test."""

import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pgserver
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

import approvals
from spaces import query as q


def owner(request: Request):
    if request.headers.get("x-owner") != "yes":
        raise HTTPException(401)


class ApprovalsTest(unittest.TestCase):
    url = "/api/approvals/a"
    token = "123:fake_test"
    body = "  Задача <b>готова</b>!\nhttps://example.invalid 🎉  "

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        pg = pgserver.get_server(tmp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            q(c, "CREATE TABLE chats(id text PRIMARY KEY)")
            q(
                c,
                "CREATE TABLE jobs(seq bigserial,id text PRIMARY KEY,chat_id text REFERENCES chats(id),prompt text,status text,result text,created_at timestamptz DEFAULT now())",
            )
            approvals.init(c)
            approvals.init(c)
        app = FastAPI()
        approvals.install(app, cls.db, owner)
        cls.ui = TestClient(app, headers={"x-owner": "yes"})
        cls.addClassCleanup(cls.ui.close)

    def setUp(self):
        env = patch.dict(
            os.environ, TELEGRAM_BOT_TOKEN=self.token, TELEGRAM_CHAT_ID="77"
        )
        env.start()
        self.addCleanup(env.stop)
        transport = patch("approvals.HTTPSConnection")
        self.http = transport.start()
        self.addCleanup(transport.stop)
        self.conn = self.http.return_value
        self.res = self.conn.getresponse.return_value
        self.res.status = 200
        self.res.read.return_value = (
            b'{"ok":true,"result":{"chat":{"id":77},"message_id":7}}'
        )
        with self.db.begin() as c:
            q(c, "TRUNCATE chats CASCADE")
            q(c, "INSERT INTO chats VALUES('a'),('b')")
            q(
                c,
                """INSERT INTO jobs(id,chat_id,prompt,status,result) VALUES
                ('one','a','prompt','done',:body),('two','b','other','done',:body),
                ('three','a','test','running',:body),('four','a','test','failed',:body)""",
                body="preamble" + self.body,
            )

    def get(self):
        r = self.ui.get(self.url)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(self.token, r.text)
        return r.json()

    def draft(self, **extra):
        r = self.ui.post(self.url, json=dict(body=self.body, **extra))
        self.assertEqual(r.status_code, 201, r.text)
        self.row = self.get()["records"][0]
        self.assertEqual(r.json()["id"], self.row["id"])
        self.path = self.url + "/" + self.row["id"]
        self.yes = {"consent": True, "seal": self.row["seal"]}

    def confirm(self, **extra):
        return self.ui.post(self.path + "/confirm", json=dict(self.yes, **extra))

    def test_exact_source_and_payload(self):
        self.assertEqual([j["id"] for j in self.get()["jobs"]], ["one"])
        self.assertEqual(
            self.ui.get(self.url + "/jobs/one").json()["body"], "preamble" + self.body
        )
        for jid in ("two", "three", "four"):
            self.assertEqual(self.ui.get(self.url + "/jobs/" + jid).status_code, 404)
            self.assertEqual(
                self.ui.post(
                    self.url, json=dict(job_id=jid, body=self.body)
                ).status_code,
                404,
            )
        self.assertEqual(
            self.ui.post(self.url, json=dict(job_id="one", body="edited")).status_code,
            422,
        )
        self.draft(job_id="one")
        with self.db.begin() as c:
            q(c, "UPDATE jobs SET result='replacement'")
        self.assertEqual(self.get()["records"][0]["body"], self.body)
        self.http.assert_not_called()
        self.assertEqual(self.confirm().json(), {"status": "sent"})
        self.http.assert_called_once_with("api.telegram.org", timeout=8)
        args = self.conn.request.call_args
        self.assertEqual(args.args, ("POST", "/bot" + self.token + "/sendMessage"))
        self.assertEqual(
            json.loads(args.kwargs["body"]),
            dict(
                chat_id="77", text=self.body, link_preview_options={"is_disabled": True}
            ),
        )
        self.assertEqual(self.confirm().status_code, 409)
        self.conn.request.assert_called_once()
        row = self.get()["records"][0]
        self.assertEqual(row["status"], "sent")
        self.assertTrue(row["decided_at"] and row["finished_at"])
        self.assertIsNone(row["seal"])

    def test_auth_and_strict_consent(self):
        self.draft()
        for path, body in [
            (self.url, None),
            (self.url + "/jobs/one", None),
            (self.url, {"body": "a"}),
            (self.path + "/confirm", self.yes),
            (self.path + "/reject", dict(self.yes, consent=False)),
        ]:
            res = self.ui.request(
                "POST" if body else "GET", path, headers={"x-owner": "no"}, json=body
            )
            self.assertEqual(res.status_code, 401)
        for extra in [
            dict(consent=False),
            dict(consent=1),
            dict(consent="true"),
            dict(destination="5"),
            dict(body="new"),
            dict(attachment="file"),
        ]:
            self.assertEqual(self.confirm(**extra).status_code, 422)
        self.assertEqual(self.confirm(seal="0" * 64).status_code, 409)
        self.assertEqual(
            self.ui.post(
                self.path.replace("/a/", "/b/") + "/confirm", json=self.yes
            ).status_code,
            404,
        )
        self.assertEqual(
            self.ui.post(
                self.path + "/reject", json=dict(self.yes, consent=False)
            ).json()["status"],
            "rejected",
        )
        self.assertEqual(self.confirm().status_code, 409)
        self.assertEqual(self.get()["records"][0]["status"], "rejected")
        self.http.assert_not_called()

    def test_helper_config_and_expiry(self):
        with self.db.begin() as c:
            aid = approvals.create_draft(c, "a", self.body)
        row = self.get()["records"][0]
        self.assertEqual(row["id"], aid)
        self.path = self.url + "/" + aid
        self.yes = dict(consent=True, seal=row["seal"])
        for config in [
            dict(TELEGRAM_CHAT_ID=""),
            dict(TELEGRAM_BOT_TOKEN="123:fake/x"),
            dict(TELEGRAM_CHAT_ID="@dynamic"),
            dict(TELEGRAM_CHAT_ID="-123"),
        ]:
            with patch.dict(os.environ, **config), self.db.begin() as c:
                with self.assertRaises(HTTPException) as exc:
                    approvals.create_draft(c, "a", "hi")
                self.assertEqual(exc.exception.status_code, 409)
                self.assertIsNone(self.get()["destination"])
                self.assertEqual(self.confirm().status_code, 409)
        for cfg in [
            dict(TELEGRAM_CHAT_ID="78"),
            dict(TELEGRAM_BOT_TOKEN="123:changed"),
        ]:
            with patch.dict(os.environ, **cfg):
                self.assertFalse(self.get()["records"][0]["can_send"])
                self.assertEqual(self.confirm().status_code, 409)
        with self.db.begin() as c:
            q(c, "UPDATE approvals SET expires_at=now()-interval '1 second'")
        self.assertEqual(self.get()["records"][0]["status"], "expired")
        self.assertEqual(self.confirm().status_code, 409)
        self.assertEqual(
            self.ui.post(
                self.path + "/reject", json=dict(self.yes, consent=False)
            ).status_code,
            409,
        )
        self.http.assert_not_called()

    def test_validation_and_tampering(self):
        for bad in [" ", "x" * 4097, "\0", self.token, "abc\u202e"]:
            self.assertEqual(
                self.ui.post(self.url, json={"body": bad}).status_code, 422
            )
        for field in ("destination", "url", "attachment", "send", "parse_mode"):
            self.assertEqual(
                self.ui.post(self.url, json={"body": "hi", field: "x"}).status_code, 422
            )
        self.draft()
        with self.db.begin() as c:
            q(c, "UPDATE approvals SET body='other'")
        self.assertFalse(self.get()["records"][0]["can_send"])
        self.assertEqual(self.confirm().status_code, 409)
        self.http.assert_not_called()

    def test_timeout_claim_visible_before_io_no_replay(self):
        self.draft()

        def timeout(*args, **kw):
            with self.db.connect() as c:
                self.claim = q(c, "SELECT state FROM approvals").scalar_one()
            raise TimeoutError(self.token)

        self.conn.request.side_effect = timeout
        with ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(lambda _: self.confirm(), range(4)))
        self.assertEqual(sorted(r.status_code for r in replies), [200, 409, 409, 409])
        self.assertEqual(self.claim, "unknown")
        self.assertTrue(all(self.token not in r.text for r in replies))
        self.assertEqual(self.get()["records"][0]["status"], "unknown")
        self.assertEqual(self.confirm().status_code, 409)
        self.assertEqual(
            self.ui.post(self.url, json={"body": self.body}).status_code, 409
        )
        self.conn.request.assert_called_once()

    def test_no_redirect(self):
        self.draft()
        self.res.status = 307
        self.res.read.return_value = b"redirect"
        self.assertEqual(self.confirm().json()["status"], "unknown")
        self.http.assert_called_once()
        self.conn.request.assert_called_once()

    def test_provider_rejection(self):
        self.draft()
        self.res.status = 403
        self.res.read.return_value = b'{"ok":false}'
        self.assertEqual(self.confirm().json()["status"], "failed")
        self.assertEqual(self.confirm().status_code, 409)
        self.conn.request.assert_called_once()

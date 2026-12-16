import base64
import json
import os
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

import notify


def b64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


class NotificationsTest(unittest.TestCase):
    path = "/api/notifications/c"

    def setUp(self):
        key = ec.generate_private_key(ec.SECP256R1())
        env = patch.dict(
            os.environ,
            dict(
                SECRET_KEY="x" * 32,
                VAPID_PRIVATE_KEY=b64(
                    key.private_numbers().private_value.to_bytes(32, "big")
                ),
                VAPID_SUBJECT="mailto:test@example.org",
                TELEGRAM_CHAT_ID="1234567",
                TELEGRAM_BOT_TOKEN="123:placeholder",
            ),
        )
        env.start()
        self.addCleanup(env.stop)
        transport = patch("notify.HTTPSConnection")
        self.conn = transport.start()
        self.addCleanup(transport.stop)
        self.conn.return_value.getresponse.return_value.status = 201
        self.db = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        self.addCleanup(self.db.dispose)
        with self.db.begin() as c:
            c.execute(text("CREATE TABLE chats(id text primary key)"))
            c.execute(
                text(
                    "CREATE TABLE jobs(id text primary key, chat_id text, status text)"
                )
            )
            c.execute(text("INSERT INTO chats VALUES('c'), ('other')"))
            c.execute(
                text("INSERT INTO jobs VALUES('j','c','done'),('k','other','failed')")
            )
            notify.init(c)
            notify.init(c)
        self.allowed = True

        def owner():
            if not self.allowed:
                raise HTTPException(401)

        app = FastAPI()
        notify.install(app, self.db, owner)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.sub = dict(
            channel="push",
            enabled=True,
            endpoint="https://fcm.googleapis.com/fcm/send/private",
            auth=b64(os.urandom(16)),
            p256dh=b64(
                ec.generate_private_key(ec.SECP256R1())
                .public_key()
                .public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
            ),
        )

    def test_ownership_and_opt_in(self):
        notify.deliver(self.db, "j", "done")
        self.conn.assert_not_called()
        self.allowed = False
        self.assertEqual(self.client.get(self.path).status_code, 401)
        self.assertEqual(self.client.put(self.path, json=self.sub).status_code, 401)

    def test_endpoint(self):
        for bad in (
            "http://fcm.googleapis.com/p",
            "https://example.org/p",
            "https://fcm.googleapis.com:443/p",
            "https://fcm.googleapis.com/p#x",
            "https://fcm.googleapis.com@localhost/p",
            "https://fcm.googleapis.com.bad/p",
            "https://fcm.googleapis.com/p\n",
        ):
            self.assertEqual(
                self.client.put(
                    self.path, json=dict(self.sub, endpoint=bad)
                ).status_code,
                422,
            )
        self.conn.assert_not_called()

    def test_push(self):
        self.assertEqual(self.client.put(self.path, json=self.sub).status_code, 200)
        with self.db.begin() as c:
            self.assertNotIn(
                self.sub["endpoint"],
                c.execute(
                    text("SELECT subscription FROM notification_targets")
                ).scalar_one(),
            )
        notify.deliver(self.db, "j", "done")
        self.conn.assert_called_once_with("fcm.googleapis.com", timeout=5)
        request = self.conn.return_value.request.call_args.kwargs
        self.assertEqual(request["headers"]["Content-Encoding"], "aes128gcm")
        self.assertTrue(request["headers"]["Authorization"].startswith("vapid "))
        result = self.client.get(self.path)
        self.assertEqual(result.json()["records"][0]["state"], "sent")
        for value in (
            self.sub["endpoint"],
            self.sub["auth"],
            os.environ["VAPID_PRIVATE_KEY"],
            os.environ["TELEGRAM_BOT_TOKEN"],
        ):
            self.assertNotIn(value, result.text)

    def test_telegram(self):
        pref = dict(channel="telegram", enabled=True)
        self.assertTrue(self.client.put(self.path, json=pref).is_success)
        notify.deliver(self.db, "k", "failed")
        notify.deliver(self.db, "j", "failed")
        notify.deliver(self.db, "j", "cancelled")
        self.conn.assert_not_called()
        for _ in range(2):
            notify.deliver(self.db, "j", "done")
        self.conn.assert_called_once_with("api.telegram.org", timeout=5)
        self.assertEqual(
            json.loads(self.conn.return_value.request.call_args.kwargs["body"]),
            {"chat_id": "1234567", "text": "Задача завершена."},
        )
        self.client.put(self.path, json=dict(pref, enabled=False))
        self.assertFalse(self.client.get(self.path).json()["telegram"])

    def test_expired(self):
        self.client.put(self.path, json=self.sub)
        self.conn.return_value.getresponse.return_value.status = 410
        notify.deliver(self.db, "j", "done")
        settings = self.client.get(self.path).json()
        self.assertEqual(settings["devices"], [])
        self.assertEqual(settings["records"][0]["state"], "expired")

    def test_error_and_disabled(self):
        self.client.put(self.path, json=dict(channel="telegram", enabled=True))
        self.conn.side_effect = Exception("private")
        notify.deliver(self.db, "j", "done")
        self.assertEqual(
            self.client.get(self.path).json()["records"][0]["state"], "failed"
        )
        with patch.dict(
            os.environ, {"VAPID_PRIVATE_KEY": "", "TELEGRAM_BOT_TOKEN": ""}
        ):
            settings = self.client.get(self.path).json()
            self.assertFalse(settings["telegramReady"])
            self.assertIsNone(settings["publicKey"])
            self.assertEqual(self.client.put(self.path, json=self.sub).status_code, 409)

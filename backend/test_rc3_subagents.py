"""RC3: sub-agent contract, model override, job snapshot, settings resolver.

Offline against disposable PostgreSQL (pgserver); provider calls are faked.
"""

import json
import tempfile
import unittest
from decimal import Decimal
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

try:
    import pgserver
except ImportError:
    pgserver = None
if __package__:
    from . import models_ui, provider, provider_vault, teams
else:
    import models_ui, provider, provider_vault, teams


@unittest.skipUnless(pgserver, "Install pgserver for local PostgreSQL")
class Rc3Test(unittest.TestCase):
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
            c.exec_driver_sql(
                "CREATE TABLE chats(id text primary key,"
                " use_memory boolean NOT NULL DEFAULT true,"
                " use_history boolean NOT NULL DEFAULT true)"
            )
            c.exec_driver_sql(
                "CREATE TABLE jobs(seq bigserial,id text unique,chat_id text references chats,"
                "created_at timestamptz default now(),prompt text,status text)"
            )
            # Same DDL as main.lifespan for the settings tables.
            c.exec_driver_sql(
                """CREATE TABLE global_chat_defaults(
                id integer PRIMARY KEY CHECK(id=1), provider_id text, model_id text,
                thinking_level text NOT NULL DEFAULT 'auto',
                use_memory boolean NOT NULL DEFAULT true,
                use_history boolean NOT NULL DEFAULT true, context_window integer,
                updated_at timestamptz NOT NULL DEFAULT now())"""
            )
            c.exec_driver_sql(
                """CREATE TABLE chat_setting_overrides(
                chat_id text PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
                provider_id text, model_id text,
                thinking_level text NOT NULL DEFAULT 'auto',
                use_memory boolean NOT NULL DEFAULT true,
                use_history boolean NOT NULL DEFAULT true, context_window integer,
                updated_at timestamptz NOT NULL DEFAULT now())"""
            )
            teams.init(c)
            models_ui.init(c)  # provider_vault + model_settings/profiles/usage
            teams.init(c)
            models_ui.init(c)

    def setUp(self):
        with self.db.begin() as c:
            c.exec_driver_sql(
                "TRUNCATE ai_profiles,chats,provider_connections,"
                "global_chat_defaults CASCADE"
            )
            c.exec_driver_sql("INSERT INTO chats(id) VALUES('a'),('b')")
            c.exec_driver_sql(
                "INSERT INTO jobs(id,chat_id,prompt,status) VALUES('job','a','p','running')"
            )
            # One provider connection with two catalog models.
            c.exec_driver_sql(
                "INSERT INTO provider_connections(id,name,kind,model,api_key_enc)"
                " VALUES('conn1','Prov','openai','chat-model','\\x00')"
            )
            c.exec_driver_sql(
                "INSERT INTO provider_models(id,provider_id,model_id,name,context_window,"
                "max_output,supports_reasoning) VALUES"
                "('m1','conn1','chat-model','Chat',128000,4096,true),"
                "('m2','conn1','spec-model','Spec',1024000,NULL,NULL)"
            )
        app = FastAPI()

        def owner():
            raise HTTPException(401)

        teams.install(app, self.db, owner)
        app.dependency_overrides[owner] = lambda: True
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.messages = [{"role": "user", "content": "prompt"}]

    def create(self, **kw):
        r = self.api.post("/api/teams/profiles", json=kw)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["id"]

    def profiles(self):
        return self.api.get("/api/teams?chat_id=a").json()["profiles"]

    def select(self, pid, chat="a"):
        r = self.api.put(f"/api/teams/selection/{chat}", json={"profile_id": pid})
        self.assertEqual(r.status_code, 200, r.text)

    # --- 1. Profile contract -------------------------------------------------
    def test_profile_contract_and_validation(self):
        old = self.create(name="old", instructions="do old")
        spec = self.create(
            name="spec",
            instructions="do spec",
            description="Specialist",
            provider_id="conn1",
            model_id="spec-model",
        )
        by_id = {p["id"]: p for p in self.profiles()}
        self.assertIsNone(by_id[old]["description"])
        self.assertIsNone(by_id[old]["provider_id"])
        self.assertIsNone(by_id[old]["model_id"])
        self.assertEqual(by_id[spec]["description"], "Specialist")
        self.assertEqual(by_id[spec]["provider_id"], "conn1")
        self.assertEqual(by_id[spec]["model_id"], "spec-model")
        base = "/api/teams/profiles"
        bad = [
            dict(name="x1", instructions="i", provider_id="conn1"),  # half pair
            dict(name="x2", instructions="i", model_id="spec-model"),
            dict(name="x3", instructions="i", provider_id="nope", model_id="spec-model"),
            dict(name="x4", instructions="i", provider_id="conn1", model_id="nope"),
            dict(name="x5", instructions="i", description="x" * 201),
            dict(name="x6", members=[old, spec], provider_id="conn1", model_id="spec-model"),
        ]
        for payload in bad:
            self.assertEqual(self.api.post(base, json=payload).status_code, 422, payload)
        # Old client PUT without new fields must not wipe them.
        r = self.api.put(base + "/" + spec, json=dict(name="spec2", instructions="do2"))
        self.assertEqual(r.status_code, 200, r.text)
        kept = {p["id"]: p for p in self.profiles()}[spec]
        self.assertEqual(kept["model_id"], "spec-model")
        self.assertEqual(kept["description"], "Specialist")
        # Explicit nulls clear the pair back to the chat model.
        r = self.api.put(
            base + "/" + spec,
            json=dict(
                name="spec2",
                instructions="do2",
                description=None,
                provider_id=None,
                model_id=None,
            ),
        )
        self.assertEqual(r.status_code, 200, r.text)
        cleared = {p["id"]: p for p in self.profiles()}[spec]
        self.assertIsNone(cleared["provider_id"])
        self.assertIsNone(cleared["description"])

    # --- 2/3. Snapshot + override passing ------------------------------------
    def snapshot_job(self, job_id="job", chat="a"):
        with self.db.begin() as c:
            snap = teams.snapshot_for_chat(c, chat)
            c.execute(
                text("UPDATE jobs SET ai_snapshot=CAST(:s AS jsonb) WHERE id=:i"),
                {"s": json.dumps(snap), "i": job_id},
            )
        return snap

    def test_snapshot_freezes_profile_and_passes_override(self):
        spec = self.create(
            name="spec",
            instructions="original",
            provider_id="conn1",
            model_id="spec-model",
        )
        plain = self.create(name="plain", instructions="plain work")
        team = self.create(name="team", members=[spec, plain])
        self.select(team)
        snap = self.snapshot_job()
        self.assertEqual([m["name"] for m in snap["members"]], ["spec", "plain"])
        # Edit + delete after enqueue: the queued job must not change.
        self.api.put(
            "/api/teams/profiles/" + spec,
            json=dict(name="spec", instructions="CHANGED"),
        )
        calls = []

        def fake(messages, model_override=None):
            calls.append((messages[0]["content"], model_override))
            if messages[0]["content"].startswith("Give a single"):
                return "summary"
            return "answer:" + messages[0]["content"]

        out = teams.run(self.db, "a", "job", self.messages, fake)
        self.assertEqual(out, "summary")
        specialist = {c[0]: c[1] for c in calls if not c[0].startswith("Give")}
        self.assertEqual(specialist["original"], ("conn1", "spec-model"))
        self.assertIsNone(specialist["plain work"])
        synthesis = [c for c in calls if c[0].startswith("Give a single")]
        self.assertEqual(synthesis[0][1], None)  # synthesis = chat model

    def test_empty_snapshot_and_legacy_job(self):
        spec = self.create(name="spec", instructions="work")
        # Snapshot taken with no selection, then a default appears: queued
        # job stays an ordinary chat answer.
        snap = self.snapshot_job()
        self.assertEqual(snap["members"], [])
        self.api.put(
            "/api/teams/default", json={"profile_id": spec, "enabled": True}
        )
        seen = []
        out = teams.run(
            self.db, "a", "job", self.messages, lambda m: seen.append(m) or "ok"
        )
        self.assertEqual(out, "ok")
        self.assertEqual(seen, [self.messages])
        # Legacy job (NULL snapshot) resolves live, incl. the global default.
        with self.db.begin() as c:
            c.exec_driver_sql(
                "INSERT INTO jobs(id,chat_id,prompt,status) VALUES('legacy','a','p','running')"
            )
        out = teams.run(
            self.db,
            "a",
            "legacy",
            self.messages,
            lambda m: "spec-answer" if m[0]["content"] == "work" else "chat",
        )
        self.assertEqual(out, "spec-answer")

    # --- 2. Inference override ----------------------------------------------
    def fake_connection(self, seen):
        def fake(conn, messages, model=None, **options):
            seen.append((conn["id"], model, options))
            return provider.Reply(
                "spec reply",
                tokens=(100, 10),
                meta={"model": model, "provider_name": "Prov"},
            )

        return fake

    def test_generate_model_override_ledger_and_budget(self):
        seen = []
        with patch.object(
            provider_vault, "get_decrypted", return_value={"id": "conn1", "kind": "openai", "model": "chat-model", "auth_type": "api_key"}
        ), patch.object(provider, "generate_connection", self.fake_connection(seen)):
            out = models_ui.generate(
                self.db, "a", self.messages, model_override=("conn1", "spec-model")
            )
            self.assertEqual(str(out), "spec reply")
            self.assertEqual(seen[0][1], "spec-model")
            # Unknown pair: controlled error, no fallback, no provider call.
            with self.assertRaises(provider.ProviderError):
                models_ui.generate(
                    self.db, "a", self.messages, model_override=("conn1", "gone")
                )
            self.assertEqual(len(seen), 1)
        with self.db.begin() as c:
            row = c.execute(
                text("SELECT provider,model,input_rate,cost FROM model_usage WHERE chat_id='a'")
            ).mappings().one()
        self.assertEqual((row["provider"], row["model"]), ("Prov", "spec-model"))
        self.assertIsNone(row["input_rate"])  # no tariff, no budget: cost unknown
        self.assertIsNone(row["cost"])

        # Active budget + unknown specialist tariff: refuse BEFORE the call.
        with self.db.begin() as c:
            c.exec_driver_sql(
                "INSERT INTO model_settings(chat_id,selected,budget) VALUES('b','default',10)"
                " ON CONFLICT(chat_id) DO UPDATE SET budget=10"
            )
            c.exec_driver_sql(
                "INSERT INTO model_profiles(chat_id,id,name,source,model,input_rate,output_rate)"
                " VALUES('b','default','d','default','chat-model',1,2)"
                " ON CONFLICT(chat_id,id) DO UPDATE SET input_rate=1,output_rate=2"
            )
        seen.clear()
        with patch.object(
            provider_vault, "get_decrypted", return_value={"id": "conn1", "kind": "openai", "model": "chat-model", "auth_type": "api_key"}
        ), patch.object(provider, "generate_connection", self.fake_connection(seen)):
            with self.assertRaises(models_ui.BudgetError):
                models_ui.generate(
                    self.db, "b", self.messages, model_override=("conn1", "spec-model")
                )
            self.assertEqual(seen, [])
            # With a tariff profile for the pair, the call goes through and
            # the ledger uses the specialist rates.
            with self.db.begin() as c:
                c.exec_driver_sql(
                    "INSERT INTO model_profiles(chat_id,id,name,source,model,input_rate,output_rate)"
                    " VALUES('b','specprof','s','vault:conn1','spec-model',3,4)"
                )
            out = models_ui.generate(
                self.db, "b", self.messages, model_override=("conn1", "spec-model")
            )
            self.assertEqual(str(out), "spec reply")
        with self.db.begin() as c:
            row = c.execute(
                text(
                    "SELECT model,input_rate,output_rate,cost FROM model_usage"
                    " WHERE chat_id='b' ORDER BY seq DESC LIMIT 1"
                )
            ).mappings().one()
        self.assertEqual(row["model"], "spec-model")
        self.assertEqual(Decimal(row["input_rate"]), Decimal(3))
        self.assertEqual(
            Decimal(row["cost"]), (100 * 3 + 10 * 4) / Decimal(1000000)
        )

    # --- 4. Settings resolver -------------------------------------------------
    def set_global(self, **kw):
        values = dict(
            provider_id="conn1",
            model_id="spec-model",
            thinking_level="low",
            use_memory=False,
            use_history=False,
        )
        values.update(kw)
        with self.db.begin() as c:
            c.execute(
                text(
                    "INSERT INTO global_chat_defaults(id,provider_id,model_id,thinking_level,"
                    "use_memory,use_history) VALUES(1,:provider_id,:model_id,:thinking_level,"
                    ":use_memory,:use_history) ON CONFLICT(id) DO UPDATE SET "
                    "provider_id=excluded.provider_id,model_id=excluded.model_id,"
                    "thinking_level=excluded.thinking_level,use_memory=excluded.use_memory,"
                    "use_history=excluded.use_history"
                ),
                values,
            )

    def test_effective_settings_matrix(self):
        with self.db.begin() as c:
            eff = models_ui.effective_settings(c, "a")
        self.assertEqual(
            (eff["provider_id"], eff["thinking_level"], eff["use_memory"], eff["source"]),
            (None, "off", True, "current"),
        )
        self.set_global()
        with self.db.begin() as c:
            eff = models_ui.effective_settings(c, "a")
        self.assertEqual(
            (eff["provider_id"], eff["model_id"], eff["thinking_level"],
             eff["use_memory"], eff["use_history"], eff["source"]),
            ("conn1", "spec-model", "low", False, False, "global"),
        )
        # Explicit model profile: global defaults must not change the chat.
        with self.db.begin() as c:
            c.exec_driver_sql(
                "INSERT INTO model_settings(chat_id,selected,thinking_level)"
                " VALUES('a','someprofile','high')"
                " ON CONFLICT(chat_id) DO UPDATE SET selected='someprofile',thinking_level='high'"
            )
            eff = models_ui.effective_settings(c, "a")
        self.assertEqual(
            (eff["provider_id"], eff["thinking_level"], eff["use_memory"], eff["source"]),
            (None, "high", True, "current"),
        )
        # Per-chat override wins even over the explicit profile; NULL pair
        # there means chat model, global pair must not leak in.
        with self.db.begin() as c:
            c.exec_driver_sql(
                "INSERT INTO chat_setting_overrides(chat_id,provider_id,model_id,"
                "thinking_level,use_memory,use_history)"
                " VALUES('a',NULL,NULL,'medium',true,false)"
            )
            eff = models_ui.effective_settings(c, "a")
        self.assertEqual(
            (eff["provider_id"], eff["thinking_level"], eff["use_memory"],
             eff["use_history"], eff["source"]),
            (None, "medium", True, False, "current"),
        )
        # Reset = delete override; explicit profile still shields from global.
        with self.db.begin() as c:
            c.exec_driver_sql("DELETE FROM chat_setting_overrides WHERE chat_id='a'")
            eff = models_ui.effective_settings(c, "a")
        self.assertEqual(eff["thinking_level"], "high")
        self.assertIsNone(eff["provider_id"])

    def test_generate_applies_global_defaults_and_falls_back(self):
        self.set_global()
        seen = []
        with patch.object(
            provider_vault, "get_decrypted", return_value={"id": "conn1", "kind": "openai", "model": "chat-model", "auth_type": "api_key"}
        ), patch.object(provider, "generate_connection", self.fake_connection(seen)):
            out = models_ui.generate(self.db, "a", self.messages)
            self.assertEqual(str(out), "spec reply")
            self.assertEqual(seen[0][1], "spec-model")
            self.assertEqual(seen[0][2].get("thinking_level"), "low")
        # Defaults point at a deleted model: fall back to the chat model path
        # instead of failing every job.
        self.set_global(model_id="gone", thinking_level="auto")
        with patch.object(provider, "generate", return_value="chat reply") as plain, patch.object(
            provider_vault, "get_default", return_value=None
        ):
            out = models_ui.generate(self.db, "a", self.messages)
            self.assertEqual(str(out), "chat reply")
            plain.assert_called_once()

    # --- 5. Metadata ----------------------------------------------------------
    def test_metadata_unknown_stays_unknown(self):
        with self.db.begin() as c:
            models = provider_vault.list_provider_models(c, "conn1")
        by_id = {m["model_id"]: m for m in models}
        self.assertIs(by_id["chat-model"]["supports_reasoning"], True)
        self.assertIsNone(by_id["spec-model"]["supports_reasoning"])
        self.assertIsNone(by_id["spec-model"]["max_output"])
        self.assertEqual(by_id["spec-model"]["context_window"], 1024000)


if __name__ == "__main__":
    unittest.main()

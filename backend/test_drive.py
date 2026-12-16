"""Drive integration with real PostgreSQL, Spaces and Lab, no external services."""

import base64
from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
import pgserver
from sqlalchemy import create_engine

import drive
import lab
import spaces
from spaces import query as q

URL = "/api/drive/a"
FILES = URL + "/files"
DOC = "/api/spaces/chats/a/files"


def owner(request: Request):
    if not request.headers.get("x-owner"):
        raise HTTPException(401)


class DriveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        pg = pgserver.get_server(temp.name)
        cls.addClassCleanup(pg.cleanup)
        cls.db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        cls.addClassCleanup(cls.db.dispose)
        with cls.db.begin() as c:
            q(
                c,
                "CREATE TABLE chats(id text primary key,title text,updated timestamptz)",
            )
            q(c, "CREATE TABLE jobs(id text primary key)")
            spaces.init(c)
            lab.init(c)
            drive.init(c)
            drive.init(c)
        app = FastAPI()
        for module in (spaces, lab, drive):
            module.install(app, cls.db, owner)
        cls.api = TestClient(app, headers={"x-owner": "yes"})
        cls.addClassCleanup(cls.api.close)

    def setUp(self):
        with self.db.begin() as c:
            q(c, "TRUNCATE chats CASCADE")
            q(c, "INSERT INTO chats(id,title) VALUES ('a','A'),('b','B')")

    def create(self, name="note.txt", text="Привет"):
        return self.api.post(FILES, json=dict(name=name, text=text)).json()

    def index(self, cid="a"):
        return self.api.get("/api/drive/" + cid).json()

    def test_guards(self):
        for path in (URL, FILES + "/x", URL + "/trash/x"):
            self.assertEqual(
                (
                    self.api.delete(
                        path + "?rev=1", headers={"x-owner": ""}
                    ).status_code
                    if path != URL
                    else self.api.get(path, headers={"x-owner": ""}).status_code
                ),
                401,
            )
        self.assertEqual(self.api.get("/api/drive/no").status_code, 404)
        self.assertEqual(self.api.get(URL + "?term=%00").status_code, 422)
        for name in ["../a.txt", "a.pdf", ".x.txt", "a.js"]:
            self.assertEqual(
                self.api.post(FILES, json=dict(name=name, text="hi")).status_code, 422
            )
        self.assertEqual(
            self.api.post(FILES, json=dict(name="a.json", text="bad")).status_code, 422
        )
        self.assertEqual(
            self.api.post(FILES, json=dict(name="a.txt", text="я" * 60000)).status_code,
            422,
        )

    def test_spaces_folders_and_transfer(self):
        f = self.api.post(DOC, files={"file": ("scan.txt", "Привет 100%_")}).json()[
            "id"
        ]
        self.api.put(DOC + "/" + f, json={"excerpt": "Привет"})
        row = self.api.get(URL, params={"term": "100%_"}).json()["files"][0]
        self.assertTrue(row["matches"] and row["linked"])
        self.assertTrue(
            self.api.get(URL, params={"term": "ПРИВЕТ"}).json()["files"][0]["matches"]
        )
        self.assertFalse(
            self.api.get(URL + "?term=nothing").json()["files"][0]["matches"]
        )
        folder = self.api.post(URL + "/folders", json={"name": "Мои"}).json()["id"]
        self.assertEqual(
            self.api.post(URL + "/folders", json={"name": "мои"}).status_code, 409
        )
        path = FILES + "/" + f
        dest = dict(name="letter.txt", folder=folder, chat="a", rev=row["rev"])
        self.assertEqual(
            self.api.patch(path, json={**dest, "name": "bad.pdf"}).status_code, 422
        )
        dest["rev"] = self.api.patch(path, json=dest).json()["rev"]
        fr = self.index()["folders"][0]
        self.assertEqual(
            self.api.delete(
                URL + "/folders/" + folder + "?rev=" + fr["rev"]
            ).status_code,
            409,
        )
        self.assertEqual(self.api.post(path + "/copy", json=dest).status_code, 409)
        dest["chat"] = "b"
        self.assertEqual(self.api.post(path + "/copy", json=dest).status_code, 404)
        dest["folder"] = None
        self.assertEqual(self.api.post(path + "/copy", json=dest).status_code, 200)
        self.assertFalse(self.index("b")["files"][0]["linked"])
        self.assertTrue(self.index()["files"][0]["linked"])
        dest["name"] = "other.txt"
        self.assertEqual(self.api.patch(path, json=dest).status_code, 200)
        self.assertEqual(self.api.get(path).status_code, 404)
        self.assertEqual(len(self.index("b")["files"]), 2)
        self.assertFalse(any(r["linked"] for r in self.index("b")["files"]))

    def test_versions_and_conflict(self):
        doc = self.create()
        path = FILES + "/" + doc["id"]
        with ThreadPoolExecutor(2) as pool:
            results = list(
                pool.map(
                    lambda s: self.api.put(
                        path, json={"text": s, "rev": doc["rev"]}
                    ).status_code,
                    ["one", "two"],
                )
            )
        self.assertEqual(sorted(results), [200, 409])
        for i in range(7):
            rev = self.api.get(path).json()["rev"]
            self.assertEqual(
                self.api.put(path, json=dict(text=str(i), rev=rev)).status_code, 200
            )
        meta = self.api.get(path).json()
        self.assertEqual(len(meta["history"]), drive.VERSIONS)
        vid = meta["history"][0]["id"]
        self.assertEqual(self.api.get(path + "?version=" + vid).json()["text"], "5")
        self.assertEqual(
            self.api.post(
                path + "/versions/" + vid, json={"rev": meta["rev"]}
            ).status_code,
            200,
        )
        self.assertEqual(
            self.api.get(DOC + "/" + doc["id"] + "?download=true").content, b"5"
        )
        self.assertEqual(self.api.delete(path + "?rev=" + meta["rev"]).status_code, 409)

    def test_trash(self):
        d = self.create()
        path = FILES + "/" + d["id"]
        self.api.put(DOC + "/" + d["id"], json={"excerpt": "Привет"})
        with self.db.begin() as c:
            drive.trash(c, "a", d["id"])
            self.assertEqual(spaces.context(c, "a", "question"), "question")
        self.assertEqual(self.api.get(DOC).json(), [])
        other = self.create()
        t = URL + "/trash/" + d["id"]
        rev = self.index()["trash"][0]["rev"]
        with patch.object(drive, "TRASH_COUNT", 1):
            self.assertEqual(
                self.api.delete(
                    FILES + "/" + other["id"] + "?rev=" + other["rev"]
                ).status_code,
                409,
            )
        self.assertEqual(
            self.api.post(t, json=dict(name=d["name"], rev=rev)).status_code, 409
        )
        self.assertEqual(
            self.api.post(t, json=dict(name="restored.txt", rev=rev)).status_code, 200
        )
        self.assertFalse(any(r["linked"] for r in self.index()["files"]))
        self.assertEqual(
            self.api.delete(
                path + "?rev=" + self.api.get(path).json()["rev"]
            ).status_code,
            200,
        )
        self.assertEqual(self.api.delete(t + "?rev=" + rev).status_code, 409)
        self.assertEqual(
            self.api.delete(t + "?rev=" + self.index()["trash"][0]["rev"]).status_code,
            200,
        )
        self.assertEqual(self.index()["trash"], [])

    def test_quota(self):
        for i in range(20):
            self.create(f"{i}.txt")
        self.assertEqual(
            self.api.post(FILES, json={"name": "extra.txt", "text": "x"}).status_code,
            409,
        )
        f = self.index()["files"][0]
        self.assertEqual(
            self.api.put(
                FILES + "/" + f["id"], json={"rev": f["rev"], "text": "changed"}
            ).status_code,
            200,
        )

    def test_lab(self):
        f = self.create(text="я" * 45000)
        path = FILES + "/" + f["id"] + "/lab"
        args = dict(rev=f["rev"], version=0, name="file.txt")
        self.assertEqual(self.api.post(path, json=args).status_code, 422)
        args["preview"] = True
        self.assertTrue(self.api.post(path, json=args).json()["truncated"])
        self.assertEqual(self.api.post(path, json=args).status_code, 409)
        args["version"] = 1
        self.assertEqual(self.api.post(path, json=args).status_code, 409)
        args["name"] = "../bad.txt"
        self.assertEqual(self.api.post(path, json=args).status_code, 422)
        self.assertEqual(self.index("b")["lab"]["files"], [])
        self.assertEqual(self.index()["lab"]["version"], 1)
        dest = dict(version=0, source="file.txt", name="fromlab.txt")
        self.assertEqual(self.api.post(URL + "/lab", json=dest).status_code, 409)
        dest["version"] = 1
        self.assertEqual(self.api.post(URL + "/lab", json=dest).status_code, 200)
        self.assertEqual(self.api.post(URL + "/lab", json=dest).status_code, 409)
        self.assertEqual(self.index()["lab"]["version"], 1)
        self.assertEqual(
            base64.b64decode(
                self.api.get("/api/lab/a").json()["files"]["file.txt"]
            ).decode(),
            "я" * 32768,
        )

    def test_version_survives_trash_without_reattaching_excerpt(self):
        created = self.create(name="Заметка.md", text="Начало")
        fid = created["id"]
        self.api.put(DOC + "/" + fid, json={"excerpt": "Начало"})
        path = FILES + "/" + fid
        rev = self.api.get(path).json()["rev"]
        self.assertEqual(
            self.api.put(path, json=dict(text="Далее", rev=created["rev"])).status_code,
            409,
        )
        updated = self.api.put(path, json=dict(text="Далее", rev=rev)).json()
        self.assertFalse(self.index()["files"][0]["linked"])
        self.assertEqual(
            self.api.delete(path + "?rev=" + updated["rev"]).status_code, 200
        )
        dropped = self.index()["trash"][0]
        self.assertEqual(
            self.api.post(
                URL + "/trash/" + fid,
                json=dict(name=dropped["name"], rev=dropped["rev"]),
            ).status_code,
            200,
        )
        info = self.api.get(path).json()
        self.assertEqual(info["text"], "Далее")
        self.assertEqual(len(info["history"]), 1)
        self.assertEqual(
            self.api.get(path + "?version=" + info["history"][0]["id"]).json()["text"],
            "Начало",
        )

    def test_lab_binary_validation_and_count_limit(self):
        values = {"code.py": "YQ==", "raw.dat": "AA=="}
        values.update({str(i) + ".txt": "Yg==" for i in range(14)})
        self.assertEqual(
            self.api.put("/api/lab/a", json=dict(version=0, files=values)).status_code,
            200,
        )
        self.assertEqual(
            self.api.post(
                URL + "/lab", json=dict(version=1, source="raw.dat", name="data.txt")
            ).status_code,
            422,
        )
        copied = self.api.post(
            URL + "/lab", json=dict(version=1, source="code.py", name="code.py.txt")
        ).json()
        self.assertEqual(
            self.api.post(
                FILES + "/" + copied["id"] + "/lab",
                json=dict(version=1, rev=copied["rev"], name="another.txt"),
            ).status_code,
            422,
        )
        self.assertEqual(self.api.get("/api/lab/a").json()["files"], values)

    def make_folder(self, name, parent=None, cid="a"):
        result = self.api.post(
            f"/api/drive/{cid}/folders", json=dict(name=name, parent=parent)
        )
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()["id"]

    def folder(self, fid):
        return next(f for f in self.index()["folders"] if f["id"] == fid)

    def test_folder_isolation_and_sibling_conflicts(self):
        root = self.make_folder("A")
        other = self.make_folder("B")
        foreign = self.make_folder("foreign", cid="b")
        child = self.make_folder("Docs", root)
        second = self.make_folder("docs", other)
        url = URL + "/folders"
        path = url + "/" + child
        rev = self.folder(child)["rev"]
        self.assertNotIn(foreign, [f["id"] for f in self.index()["folders"]])
        for parent, status in ((foreign, 404), ("../A", 422), ("0" * 32, 404)):
            self.assertEqual(
                self.api.post(url, json=dict(name="test", parent=parent)).status_code,
                status,
            )
            self.assertEqual(
                self.api.patch(path, json=dict(parent=parent, rev=rev)).status_code,
                status,
            )
        for name in ["..", "a/b", "b\\a", " "]:
            self.assertEqual(
                self.api.post(url, json=dict(name=name, parent=root)).status_code, 422
            )
        self.assertEqual(
            self.api.post(url, json=dict(name=" DOCS ", parent=root)).status_code, 409
        )
        self.assertEqual(
            self.api.patch(path, json=dict(parent=other, rev=rev)).status_code, 409
        )
        self.assertEqual(
            self.api.patch(path, json=dict(name="new", rev=rev)).status_code, 200
        )
        self.assertEqual(self.folder(child)["parent"], root)
        self.assertEqual(
            self.api.patch(path, json=dict(parent=None, rev=rev)).status_code, 409
        )
        self.assertEqual(
            self.api.patch(
                path, json=dict(parent=None, rev=self.folder(child)["rev"])
            ).status_code,
            200,
        )
        self.assertIsNone(self.folder(child)["parent"])
        self.assertEqual(self.folder(second)["parent"], other)
        self.assertEqual(
            self.api.post(
                FILES, json=dict(name="x.txt", text="hello", folder=foreign)
            ).status_code,
            404,
        )

    def test_cycles_and_depth_include_descendants(self):
        url = URL + "/folders/"
        chain = []
        for i in range(drive.MAX_DEPTH):
            chain.append(self.make_folder(str(i), chain[-1] if chain else None))
        self.assertEqual(
            self.api.post(
                URL + "/folders", json=dict(name="extra", parent=chain[-1])
            ).status_code,
            409,
        )
        root = chain[0]
        rev = self.folder(root)["rev"]
        for parent in (root, chain[-1], self.make_folder("new")):
            self.assertEqual(
                self.api.patch(
                    url + root, json=dict(parent=parent, rev=rev)
                ).status_code,
                409,
            )
        self.assertEqual(self.api.delete(url + root + "?rev=" + rev).status_code, 409)
        self.assertIsNone(self.folder(root)["parent"])
        with self.db.begin() as c:
            q(c, "DELETE FROM chats WHERE id='a'")
            self.assertEqual(q(c, "SELECT count(*) FROM drive_folders").scalar(), 0)

    def test_concurrent_opposite_moves(self):
        a, b = self.make_folder("a"), self.make_folder("b")
        revs = {f["id"]: f["rev"] for f in self.index()["folders"]}

        def move(fid):
            return self.api.patch(
                URL + "/folders/" + fid,
                json=dict(parent=b if fid == a else a, rev=revs[fid]),
            ).status_code

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(move, (a, b))), [200, 409])
        self.assertEqual(sum(f["parent"] is None for f in self.index()["folders"]), 1)

    def test_nested_move_trash_and_watch(self):
        root = self.make_folder("top")
        branch = self.make_folder("branch", root)
        leaf = self.make_folder("leaf", branch)
        with self.db.begin() as c:
            q(
                c,
                "CREATE TABLE inbox_rules(chat_id text, folder text REFERENCES drive_folders ON DELETE SET NULL, mode text, stopped boolean, remaining int)",
            )
            q(c, "INSERT INTO inbox_rules VALUES('a',:id,'agent',false,2)", id=branch)

        def cleanup():
            with self.db.begin() as c:
                q(c, "DROP TABLE inbox_rules")

        self.addCleanup(cleanup)
        doc = self.api.post(
            FILES, json=dict(name="nested.txt", folder=leaf, text="v1")
        ).json()
        path = FILES + "/" + doc["id"]
        rev = self.api.put(path, json=dict(rev=doc["rev"], text="v2")).json()["rev"]
        self.assertEqual(self.api.delete(path + "?rev=" + rev).status_code, 200)
        self.assertEqual(
            self.api.patch(
                URL + "/folders/" + branch,
                json=dict(parent=None, name="moved", rev=self.folder(branch)["rev"]),
            ).status_code,
            200,
        )
        self.assertEqual(self.folder(branch)["watch"], "agent")
        self.assertIsNone(self.folder(leaf)["watch"])
        self.assertEqual(self.folder(leaf)["parent"], branch)
        for expected in (leaf, None):
            dropped = self.index()["trash"][0]
            self.assertEqual(dropped["folder"], expected)
            self.assertEqual(
                self.api.post(
                    URL + "/trash/" + doc["id"],
                    json=dict(rev=dropped["rev"], name=dropped["name"]),
                ).status_code,
                200,
            )
            self.assertEqual(self.index()["files"][0]["folder"], expected)
            info = self.api.get(path).json()
            self.assertEqual(info["text"], "v2")
            self.assertEqual(
                self.api.get(path + "?version=" + info["history"][0]["id"]).json()[
                    "text"
                ],
                "v1",
            )
            if expected:
                self.assertEqual(
                    self.api.delete(path + "?rev=" + info["rev"]).status_code, 200
                )
                self.assertEqual(
                    self.api.delete(
                        URL + "/folders/" + leaf + "?rev=" + self.folder(leaf)["rev"]
                    ).status_code,
                    200,
                )

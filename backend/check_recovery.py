"""Exercise actual PG custom dump -> age -> PG restore on two disposable DBs.
Uses pyrage for the age binary format, not a test of the Docker/age CLI wrapper.
"""

import os, subprocess, tempfile, secrets
from pathlib import Path
import pgserver, pyotp, pyrage
from redislite import Redis
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from uuid import uuid4


def check():
    bin_dir = Path(pgserver.__file__).parent / "pginstall" / "bin"
    ops = Path(__file__).resolve().parents[1] / "ops"
    with tempfile.TemporaryDirectory() as d:
        pg = pgserver.get_server(d + "/pg")
        cache = Redis()
        try:
            uri = pg.get_uri()
            owner_file = Path(d) / "fixture"
            owner_file.write_text(pyotp.random_base32())
            os.environ.update(
                APP_PASSWORD=secrets.token_hex(20),
                SECRET_KEY=secrets.token_hex(32),
                AI_MODEL="test",
                DOMAIN="fixture.example",
                TOTP_FILE=str(owner_file),
                DATABASE_URL=uri.replace("postgresql://", "postgresql+psycopg://"),
                REDIS_URL="unix://" + cache.socket_file,
            )
            import main as m

            with TestClient(m.app, base_url="https://fixture.example"):
                with m.db.begin() as c:
                    m.q(c, "INSERT INTO chats(id,title) VALUES('a','Recovery test')")
                    m.q(
                        c,
                        "INSERT INTO jobs(id,chat_id,prompt,status,result) VALUES('job','a','Check','done','OK')",
                    )
                    m.q(
                        c,
                        "INSERT INTO library_entries(id,kind,title,body,enabled,relevant) VALUES ('n','memory','Local','Note',true,false)",
                    )
                    m.q(
                        c,
                        "INSERT INTO drive_folders(id,chat_id,name) VALUES('fld','a','Scans')",
                    )
                    m.q(
                        c,
                        "INSERT INTO space_files(id,chat_id,drive_folder,name,body,preview) VALUES('doc','a','fld','note.txt',:data,'OCR 425')",
                        data=b"OCR 425",
                    )
                    m.q(
                        c,
                        "INSERT INTO inbox_rules(id,chat_id,folder,label,mode,lang,goal,profile,remaining) VALUES('recipe','a','fld','Scans','local','mixed','','',3)",
                    )
                    m.q(
                        c,
                        "INSERT INTO jobs(id,chat_id,prompt) VALUES('pending','a','/inbox note.txt')",
                    )
                    m.q(
                        c,
                        "INSERT INTO inbox_runs(job_id,rule_id,fid,digest,source_name) SELECT 'pending','recipe',id,sha256(body),name FROM space_files WHERE id='doc'",
                    )
                    m.lab._store(c, "a", 0, {"a.txt": "YQ=="})
                    m.q(
                        c,
                        "INSERT INTO jobs(id,chat_id,prompt) VALUES('approved','a','/mission linux · demo')",
                    )
                    m.q(
                        c,
                        "INSERT INTO missions(id,chat_id,goal,profile,status,snapshots,pending,operation) VALUES('m','a','demo','test','tool_running','[]','approved','step')",
                    )
                    m.q(
                        c,
                        "INSERT INTO mission_actions(id,mid,ordinal,payload,state,job_id) VALUES('a','m',1,'{}','approved','approved')",
                    )
                with m.db.connect().execution_options(
                    isolation_level="AUTOCOMMIT"
                ) as c:
                    m.q(c, "CREATE ROLE lavash LOGIN SUPERUSER")
                    m.q(c, "CREATE DATABASE lavash OWNER lavash TEMPLATE template0")
                from sqlalchemy.engine import make_url

                dest = str(make_url(uri).set(username="lavash", database="lavash"))
                # Exact data filter used by the operating script.
                arg = next(
                    l.strip().split("'")[1]
                    for l in (ops / "dr.sh").read_text().splitlines()
                    if "--exclude-table-data=" in l
                )
                dump = subprocess.check_output(
                    [
                        bin_dir / "pg_dump",
                        "-Fc",
                        "--no-owner",
                        "--no-privileges",
                        "--no-tablespaces",
                        "--exclude-table-data=" + arg,
                        "-d",
                        uri,
                    ]
                )
                key = pyrage.x25519.Identity.generate()
                sealed = pyrage.encrypt(dump, [key.to_public()])
                del dump
                plain = pyrage.decrypt(sealed, [key])
                del key
                sql = subprocess.check_output(
                    [
                        bin_dir / "pg_restore",
                        "--file=-",
                        "--exit-on-error",
                        "--no-owner",
                        "--no-privileges",
                        "--no-tablespaces",
                    ],
                    input=plain,
                )
                intro = (ops / "empty.sql").read_bytes()
                outro = (ops / "core.sql").read_bytes() + (
                    ops / "check-auth.sql"
                ).read_bytes()
                outro += (ops / "after-restore.sql").read_bytes()
                command = [
                    bin_dir / "psql",
                    "-X",
                    "-w",
                    "-qAt",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-d",
                    dest,
                ]
                subprocess.run(
                    command,
                    input=intro + b"\n" + sql + b"\n" + outro + b"\nCOMMIT;\n",
                    stdout=subprocess.DEVNULL,
                    check=True,
                )
                assert (
                    subprocess.check_output(
                        command,
                        input=b"select j.result,l.body from jobs j cross join library_entries l where j.id='job';\n",
                    ).strip()
                    == b"OK|Note"
                )
                assert (
                    subprocess.run(
                        command,
                        input=intro,
                        stderr=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                    ).returncode
                    != 0
                )
                assert (
                    subprocess.check_output(
                        command,
                        input=b"SELECT d.name,convert_from(s.body,'UTF8'),l.version,r.stopped,j.status FROM space_files s JOIN drive_folders d ON d.id=s.drive_folder JOIN inbox_rules r ON r.folder=d.id JOIN inbox_runs u ON u.rule_id=r.id JOIN jobs j ON j.id=u.job_id JOIN lab_spaces l ON l.chat_id=j.chat_id;\n",
                    ).strip()
                    == b"Scans|OCR 425|1|t|cancelled"
                )
                assert (
                    subprocess.check_output(
                        command,
                        input=b"SELECT m.status,a.state,j.status FROM missions m JOIN mission_actions a ON a.mid=m.id JOIN jobs j ON j.id=a.job_id;\n",
                    ).strip()
                    == b"failed|cancelled|cancelled"
                )
                print("PASS: approved tool jobs cannot restart from a restored backup")
                print(
                    "PASS: folder and OCR, lab version restored, rule stopped and pending folder job cancelled"
                )
                print(
                    "PASS: age format + pg_dump -> clean DB, history/memory verified, overwrite rejected"
                )
        finally:
            cache.shutdown()
            pg.cleanup()


if __name__ == "__main__":
    check()

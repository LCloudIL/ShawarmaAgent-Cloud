# RC2 addendum

Restore via `ops/after-restore.sql` cancels unapproved, approved and running mission actions. Before starting the worker, check queues, deadlines and allowed tools; do not connect the old Redis. The Meta Model API key does not need to be carried into the dump. Store it separately together with the rest of `.env`.

---

# ShawarmaAgent Cloud backup and disaster recovery

**This is a full logical copy of the application database, not a chat export and not a server image.** For this version, use the commands below instead of the old instructions for unencrypted `*.dump` files and cron. The scripts send nothing outside and do not install a timer themselves.

## What is saved

- `pg_dump -Fc` takes a consistent snapshot of the `lavash` DB: schema, sequences, chats, tasks and results, schedules, automations and the run log, files and images, memory, profiles, costs, notifications and other application tables. It can be done on a running project, but not simultaneously with a schema change. This is **not** WAL/PITR: work after the snapshot starts does not get into it.
- Lab working files, input snapshots, code and saved artifacts (`lab_spaces`, `lab_runs`) are included in the DB. The `compute:/ipc` exchange queue, runner temporary directories, process state and `browser_work` are not included. Do not carry over old `.job`, `.result` files and exchange volumes: a repeat run is possible. Use new empty volumes. Do not enable the runner without the project-provided `runsc` isolation.
- Not included: cluster roles, their passwords and rights, PostgreSQL configuration, Redis (sessions, trusted devices, Celery queue), `.env`, initial sign-in data, `secrets/owner_totp`, Caddy certificates/volumes, images, sources and local browser data. Data of tables with registration/session names is additionally filtered out (`ops/dr.sh`); when changing the schema, review the filter and `ops/check-auth.sql`. User texts, files and Web Push subscriptions are **confidential**; message content is not cleaned.
- Separately store the project version, Compose files and selected add-ons, image versions, domain/DNS, settings and a **separate protected reserve** of `.env`, integration keys and TOTP, or an owner re-binding procedure. Do not put them next to DB copies. Old push subscriptions need the original `SECRET_KEY` and VAPID keys; when changing them, reconnect devices. For a new cluster you can set a new `POSTGRES_PASSWORD` before first initialization. If compromised, change the secrets. Do not carry over the old Redis: sign in again.

## Setup and creation

Ubuntu 24.04, Docker Engine with the local socket `/var/run/docker.sock`, Compose v2, Bash and standard `coreutils`/`util-linux`. Run server commands as an administrator. The project and scripts run from root must not be writable by others. On the server and on a trusted key machine, install `age` (`sudo apt install age`).

**Only on a trusted machine**, outside the project and backup servers:

```bash
umask 077
age-keygen -o lavash.agekey
age-keygen -y lavash.agekey > backup.recipient
```

Keep two protected independent copies of `lavash.agekey` off the server. Losing the key is irreversible. To change the recipient, keep the old key until the end of the retention period of all corresponding archives. Transfer to the production server **only `backup.recipient`**, verifying the public key over an independent channel. A single public X25519 key `age1…` without comments. The private key is needed neither for creation nor for rotation.

On the production server after application initialization:

```bash
cd /opt/shawarma-agent
install -d -m 0700 /etc/lavash /var/backups/lavash
install -m 0600 /path/to/backup.recipient /etc/lavash/backup.recipient
chmod 750 backup.sh ops/*.sh
./backup.sh create
```

`sh backup.sh` without arguments also creates one copy. The script connects only to the local `db` from `compose.yaml` via the socket inside the container, role `lavash`, without passing passwords. Use the same Compose project name as at startup (`COMPOSE_PROJECT_NAME`, if set). Do not point the script at an external DB. Do not output `.env`, the expanded `docker compose config` or secrets to logs.

The result is the path `/var/backups/lavash/lavash-<UTC>-<suffix>/` with `db.dump.age` and `sha256`. The dump stream is encrypted immediately; a plaintext dump is not written to the host. After checking the ciphertext SHA-256, the directory is published by renaming. Copy the **entire** directory after successful completion. A checksum check does not replace `verify`. Host parameters: `AGE_RECIPIENT_FILE`, `BACKUP_DIR` (absolute path, owner is the invoking user, mode `0700`). These are not application `.env` variables.

**A local copy does not save you from losing the server.** Arrange independent delivery of encrypted directories to another medium / immutable storage, separate retention periods and arrival monitoring. Record the hash and source in an independent log. Encryption does not confirm the sender's identity: any holder of the public key can create a new archive. Restore only trusted copies: the dump contains executable SQL. The script does not touch old unencrypted `.dump` files; separately ensure their protection and decommissioning.

## Verification by full restore

Immediately after the first copy, a key change, a PostgreSQL/application version change, and then regularly (for example, monthly), verify a copy **from external storage on a separate trusted stand**. Allocate space for the DB, indexes and WAL. Use the same release and PostgreSQL 17, a new local project and empty volumes. Prepare a separate test configuration from `.env.example` for Compose; production tokens are not needed to verify the DB. Do not start the API, Redis, scheduler or workers.

```bash
cd /opt/shawarma-agent
docker compose up -d --wait db
COPY=/path/to/copy-directory
AGE_IDENTITY_FILE=/secure-medium/lavash.agekey ./backup.sh verify "$COPY"
```

Specify the path to the file, not the key contents. `verify` checks SHA-256, creates a **new** DB `lavash_verify_<random UUID>` from `template0`, decrypts and fully imports the archive, checks the base tables and the absence of authorization data, then deletes only this verification DB. On error, the exit code is non-zero. After a node crash, check remaining test DBs and `.partial.*` manually, reconciling with the log. Do not use name patterns for deletion. Remove the key medium. Record the snapshot date, result, duration and configuration availability; separately rehearse sign-in and data checks on an isolated stand.

## Daily timer and rotation

After a successful manual cycle, disable the previous cron job if there was one. The installer is designed for `/opt/shawarma-agent` and the standard paths above. It does not replace existing units with the same names.

```bash
cd /opt/shawarma-agent
bash ops/install-timer.sh --install
systemctl start lavash-backup.service
systemctl list-timers --all lavash-backup.timer
journalctl -u lavash-backup.service -n 30 --no-pager
```

Daily at 03:15 UTC with up to 5 minutes of jitter, `Persistent=true` — an attempt after a miss while powered off. `./backup.sh run` first creates a copy and only on success calls rotation. `./backup.sh rotate` is separate: it **deletes** standard-format directories older than `KEEP_DAYS=30` days by UTC name, keeping at least the `KEEP_MIN=7` newest copies. Both values are from 1 to 9999. To change them, set `Environment=KEEP_DAYS=60`, etc., in `[Service]` via `systemctl edit lavash-backup.service`; when changing the directory, also update `ReadWritePaths`. Do not combine jobs: the directory is locked with `flock`. To disable: `systemctl disable --now lavash-backup.timer`.

Set up independent alerting for errors, lack of space, no fresh copy within 26 hours, and overdue verification. Daily frequency means a potential loss of about a day **only with successful runs and off-server copying**. The timer does not decrypt archives and does not make remote copies.

## Disaster recovery without overwriting

1. Exclude writes and double execution: stop incoming traffic and the old `beat`, `api`, `worker`, wait for active operations to finish, stop `runner`/`pilot` if enabled. In the old project, use the same Compose files and project name as at startup. Do not delete old volumes; prevent autostart of the old installation. For a planned move, make a final copy with `db` running after stopping the other services.
2. On a **new** isolated host with empty volumes, restore a consistent application version and a separate configuration; check the project and domain. Bring up **only `db`**. Do not start the API: it creates tables. Run `verify` as above, then:

```bash
AGE_IDENTITY_FILE=/secure-medium/lavash.agekey ./backup.sh restore "$COPY" --confirm-empty-lavash
```

The target is hard-coded: only `lavash` in the local `db`. Import requires explicit confirmation and the absence of other running project services, external clients and user objects. Checking and import run in one transaction without `--clean`, `DROP DATABASE` of the production DB, or creation over existing tables. `COMMIT` is sent only after successful decryption and `pg_restore`. If the connection drops, first determine the state; do not retry over data. For a new attempt, prepare another clean project. Remove the private key.

3. **Do not start worker and beat.** An empty Redis does not cancel `queued` tasks in PostgreSQL: the dispatcher may enqueue them again. For `running` ones, an external effect may already have happened; overdue schedules and chains may activate immediately. First reconcile charges and sends with actual results, especially after the snapshot time. A check without outputting user texts:

```bash
docker compose exec -T db psql -X -w -U lavash -d lavash -v ON_ERROR_STOP=1 <<'SQL'
SELECT status, count(*) FROM jobs GROUP BY status;
SELECT id, status, created_at FROM jobs WHERE status IN ('queued','running');
SELECT id, next_at FROM schedules ORDER BY next_at;
SELECT id, paused, next_at FROM automations;
SQL
```

4. Keep the original archive unchanged. To conservatively cancel all unfinished tasks and pause rules **on the restored instance**, after agreeing with the owner you can run the block below. This is a separate data change, not part of `restore`; cancellation does not roll back external actions. Instead of mass cancellation, you can review tasks one by one with background services off.

```bash
docker compose exec -T db psql -X -w -U lavash -d lavash -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
UPDATE jobs SET status='cancelled', phase=NULL WHERE status IN ('queued','running');
UPDATE automations SET paused=true, next_at=NULL WHERE NOT paused;
COMMIT;
SQL
```

5. Simple `schedules` have no pause: **leave beat off** until you review all dates. Bring up a new Redis and API, then Caddy only with controlled access. Check `/api/health`, a new TOTP sign-in, chats, attachments, logs and lab files. In the interface, delete and recreate unneeded or overdue simple schedules with the needed future dates; recheck automations, notifications, budgets and permissions. Do not send new tasks until reconciliation is complete.

```bash
docker compose up -d --build --wait redis api
docker compose up -d --build --wait caddy
# Only after reconciliation and stopping the old contour:
docker compose up -d --build --wait worker
docker compose up -d --build --wait beat
```

6. If add-ons are required, use a consistent `-f` set and clean volumes from the very start of application services. Enable rules one by one, keep one beat instance. Switch traffic, check one safe task, the absence of duplicates, and a new backup cycle. Until acceptance, leave the old contour stopped; before rolling back, stop the new one and reconcile changes after the switch.

### Version 0.4

The new `pilot_watch` and `jobs.doc_parts` data belong to the application database; do not resume an interactive session after a crash, and do not carry over old exchange queues and service authorization volumes. On restore, recheck memory and history permissions, disable old schedules at the source, then reconnect AI subscriptions. Do not copy `chatgpt_state` or `copilot_state` into the backup folder.

### Version 0.5

[Standard restore](ops/after-restore.sql) stops folder watching, cancels queued and active tasks of these rules, and preserves results. This applies when using the script from build 0.5, not a plain pg_restore. Recreate rules only after checking the provider and folder contents: existing files will also be processed. Old schedules and chains are separate mechanisms; check them before starting worker and Beat. Use new empty queue and IPC volumes. Do not reuse the old queue.


## Note for 1.0.0-rc.1

When restoring with the RC script version, new rules are stopped. Missions in progress are marked interrupted, the sub-agent queue is cancelled, and pending approvals are declined. Check old schedules separately, before starting worker and Beat. Do not carry over old Redis and IPC volumes.

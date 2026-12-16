# Server status

The owner panel in Studio. While it is open and the tab is visible, the snapshot refreshes 10 seconds after the previous response. "Refresh" requests a snapshot immediately. Times are shown in the device time zone. On a network failure, the previous snapshot is shown with a warning; after an access denial, the data is hidden.

## How to read the indicators

- **API, PostgreSQL, Redis** — the result of this request, `SELECT 1`, and `PING` respectively. This is not a write check or a readiness check for all subsystems. A database failure does not turn the task count into zero. Checking the owner session also needs Redis: on a complete Redis failure, the snapshot itself may be unavailable. There is no authorization bypass.
- **Worker** — one shared signal when `execute` starts or `dispatch` runs. The normal benchmark is no older than 30 seconds. This is not a process counter, not proof that the scheduler works, and not a check of every container. Long jobs may occupy all workers. If the queue grows and the signal is stale, check the database and Redis first, then the `worker` and `beat` processes.
- **Tasks** — counters over the entire stored history of all chats, including imports. Each tab shows up to 20 rows: running first, then waiting (in enqueue order), or the most recently finished by creation date. Errors are also included in finished. The number is the sequential number in the database. Expand a row for start and end times. In the queue, waiting is measured; after the start, the time until the snapshot or the transition to a terminal state. For an interrupted task, this is the time the cancellation or error was recorded, not a guaranteed process stop. No timestamps on old or imported records means no computed duration.
- **API environment** — the average CPU time of the current API process between measurements (100% = one core; it may be absent on the first snapshot), its resident RSS memory in Linux, and the filesystem available from the API. The bar shows used space. The filesystem reserve may not be included in free space. These are not whole-host indicators, container limits, worker resources, or free space on the PostgreSQL volume.
- **Storage** — the size of the whole current database and of individual tables with indexes and TOAST. The sizes do not add up. This is not the backup size. An unavailable indicator is marked with a dash.
- **Service settings** — only local API configuration signs: flags, presence of the required parameters, and lists of allowed sites and sources. The presence of parameters does not confirm their correctness, service availability, sign-in, or quota. The panel does not contact models or additional services and does not run trial tasks.

## Connecting and verification

`monitor.init(c)`, after `jobs` is created, installs in PostgreSQL 14+ a single-signal table, indexes, and the `finished_at` field. A `BEFORE UPDATE OF status` trigger stamps the time in **the same** row update on transition to a terminal status; there are no extra history writes or recalculation of old data. `monitor.pulse(c)` is called in the worker's short transaction at the start of `execute` and `dispatch`, before long work. On contention for the stamp, the second call skips the update. The stamp is visible after the transaction commits.

`monitor.install(app, db, owner)` registers only `GET /api/monitor` with `Depends(owner)`. The snapshot reads PostgreSQL in `READ ONLY` mode; Redis receives only `PING` besides the usual session check. The response contains no prompts, model answers, chat names, raw errors, addresses, paths, or environment variable values. The `Monitor` component is exported by default with no parameters.

From the project root: `../v/bin/python backend/test_monitor.py` (temporary PostgreSQL via `pgserver`, Redis mocked), then `cd frontend && node_modules/.bin/tsc --noEmit`.

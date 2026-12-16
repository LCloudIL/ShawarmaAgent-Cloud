# Automations

In the modal window, open "Create". Choose an existing chat, a task, and, if needed, a run count (1–1,000,000). An empty field means no limit. The limit is consumed when the task is queued, even if the task is later cancelled or fails. Pausing and deleting do not cancel already-created tasks. "Log" shows the latest 100 runs across all chats, including deleted rules, as long as the corresponding tasks exist.

## Schedule

Numeric cron: minute (0–59), hour (0–23), day of month (1–31), month (1–12), day of week (0–7, Sunday is 0 or 7). `*`, comma-separated lists, ranges, and steps are supported. If both day fields do not start with `*`, a match on either is enough; otherwise both must match. Seconds, names, and macros are not supported. The date must exist within the next 10 years.

- `0 9 * * 1-5`, `Europe/Moscow` — weekdays at 09:00 Moscow time.
- `*/15 8-17 * * *`, `Europe/Berlin` — every 15 minutes from 08:00 to 17:45 Berlin time.

A system IANA time zone database (`tzdata`) is required. At the spring clock change, a nonexistent time is skipped; at the autumn change, the first occurrence is chosen. The UI shows the next run and the log in the device's time zone. After server downtime, several missed runs merge into one run, and after a manual pause the countdown runs only from the moment of resuming.

## Chains

Every successful reply (`done`) in the source chat starts a task in the target chat, including replies to tasks from other rules. On cancellation, error, or pause, the run is skipped. By default only the task is passed; a checkbox adds the reply text after the task, truncated to 16,000 characters in total. Mind privacy and possible instructions in someone else's text. Self-references and cycles are forbidden, including paused links or links with an exhausted limit. Delete an unwanted link to change the direction. Several rules can spawn several tasks: mind the API cost.

## Integration

`init(c)` after creating `chats` and `jobs`; `install(app, db, owner)` connects `/api/automations` (GET, POST) and `/{id}` (PATCH `{"paused":true}` or `false`, DELETE). `tick(c, enqueue)` under the dispatcher lock, up to 100 rules per pass. `completed(c, chat_id, job_id, status, enqueue)` after successfully updating the task row in the same transaction. `enqueue` returns a string identifier. The `<Automations chatId={chatId} />` component renders inside the shared modal window. Check from `backend`: `../../v/bin/python -B test_automations.py` with `pgserver`.

## Additions in 0.4

For rules, you can set a start and end of validity in the browser's local time. The cron time zone itself is set separately. "Now" queues an extra run of an active cron rule without reducing the remaining count and with a separate log entry. The option to skip when delayed by more than 30 minutes recomputes the next time without charging the missed run. By default, the previous merging of late runs is preserved. To pass a reply through a chain, enable the checkbox and use `{{result}}` once; if the marker is absent, the reply is appended at the end. Code and interactive `/guide` waiting are not supported by rules. Closing the PWA does not stop automation, but external connections and the server must remain available.

# Specialists and teams

1. On the "Agents" tab, set a name and an instruction, for example "Editor" — "Check the text for coherence and highlight the three most important edits". Profiles are shared across all of the owner's chats. Limit: 50 profiles, name up to 60 characters, instruction up to 3000.
2. On the "Teams" tab, choose two to four different specialists. A team cannot include other teams. To delete a member, first remove them from all teams.
3. Choose the executor in a saved chat. The change applies when processing starts, including to the queue and schedules. "Regular reply" turns team mode off. Deleting the active profile resets the selection in all affected chats. The `/tools` and `/mcp` commands are handled separately.
4. "Runs" → "Refresh" shows the chat's last 50 steps: status, time, and the first 4000 characters of the reply. This is the reply text, not the model's internal reasoning. Records are stored in PostgreSQL until the task is deleted; deleting a profile does not erase the log.

Each specialist gets its own system prompt and the chat context. One specialist is one call. A team runs its members in parallel through the supplied `generate` function; actual concurrency depends on cost-accounting locks and the provider. Two or more replies are passed to the model for a single synthesis (up to 4000 characters from each, as untrusted data). If only one reply is ready, it is returned without synthesis; if synthesis fails, fragments of the replies are shown. If nobody replied, the task ends with an error.

No more than five calls per run, with no retries or recursion. Each call may be billed separately. Waiting is up to 60 seconds for the shared round and up to another 60 for synthesis, not counting database operations. A timeout stops the waiting but does not cancel a call that has already started: it may be billed, and a late reply is discarded. Five concurrent slots per process are allocated to team mode, including overdue calls until they finish. Do not put secrets in instructions or requests.

Integration: `teams.init(c)` after `chats` and `jobs` are created, `teams.install(app, db, owner)`, `teams.run(db, chat_id, job_id, messages, generate)`. All `/api/teams` routes require owner authorization. Check from `backend`: `../../v/bin/python -m unittest -v test_teams` (a temporary PostgreSQL needs `pgserver`; no external model is used).

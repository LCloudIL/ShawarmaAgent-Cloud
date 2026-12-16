# Sub-agents: one goal, separate dialogs

Open a saved chat and the "Sub-agents" panel. For a new session, specify a goal (up to 2,000 characters), optionally add a shared brief (up to 8,000), and choose two to four specialists. Individual profiles from [teams](TEAMS.md) are available, as well as basic roles: analyst, critic, planner, and editor. The team assignment in the main chat does not change.

- You can add up to three files **from this chat**. At launch, the server copies only the name and the first 6,000 characters of each file's extracted text. Snapshots and specialist instructions are stored in PostgreSQL independently of changes to or deletion of the originals. They are read-only; there is no access to the file tree, chat history, memory, code, browser, or tools.
- Check the model, rates, and materials before launching. Each specialist receives their role, the goal, the brief, and all selected snapshots. The initial round is up to four calls, one per specialist. Without a USD limit they run in parallel; with a limit, sequentially, so usage is checked and charged before the next call. The provider itself may also limit parallelism.
- A question under an answer is addressed **only to that specialist**. They receive the same source data and up to five of the latest successful pairs from their own dialog (up to 6,000 characters per answer), without neighbors' answers and without the synthesis. All steps are saved in the session; answers are limited to 50,000 characters. You can return via the session list. The limit is 60 steps per session, including cancelled ones.
- "Build synthesis" is available after the current steps finish, if at least two specialists have answered. The model receives the shared materials and the latest successful answer of each respondent (up to 7,000 characters) with their question (up to 1,200). After follow-ups, the synthesis can be updated. A follow-up or a synthesis is one more call each. There is no automatic synthesis.
- The [rates and overall chat budget](MODELS.md) apply, or the subscription limits. Unpriced calls do not mean a zero price; the last call may exceed the budget. The session records the provider, model, and profile ID; when switching, restore the original profile. The rate and limit are checked at call time. Deleting a profile may make it impossible to continue the session, but saved answers remain available.
- Stopping one step or all active steps does not delete answers already received. A late answer from a cancelled step is discarded, but a request already sent may still be charged. After a failure, unfinished calls are not retried automatically. Check the statuses and send a follow-up if needed.

## Integration

`swarm.init(c)` creates `swarm_sessions` and `swarm_turns`; `swarm.install(app, db, owner)` connects owner-only routes. The `teams`, `models_ui`, and `spaces` tables are required, plus the standard `chats` and `jobs`. In the dispatcher, `swarm.tick(c, enqueue)` atomically binds saved steps to `/swarm` jobs (one for the starting round, then one per request). The shared chat queue preserves order. The dispatcher also closes child steps of cancelled jobs and marks stuck runs older than eight minutes as failed.

After a job is claimed normally, `swarm.execute(db, job)` completes it and returns the final status, or `None` if no processing is needed. One successful step is enough for `done`; errors are visible per step. Only a service result without session content goes into `jobs`. A manually typed command without linked steps does not call the model. For `/swarm`, exclude the regular history, chains, and repeated job completion. Interface: `Swarm` (default export), parameter `chatId: string`.

API base: `/api/swarm/{cid}`. All POSTs require `profile` from `model.profile` and `consent: true`. POST returns `{id}` with the session identifier.

| Request | Data |
| --- | --- |
| `GET` | Model and cost estimates for the chat, specialists, files, session list; `?session={sid}` adds the content in `current` |
| `POST` | `goal`, `agents` (IDs), optional `brief`, `files` (IDs) |
| `POST /{sid}/ask` | `agent`, `question` (up to 4,000 characters) |
| `POST /{sid}/synthesis` | Model confirmation only |
| `DELETE /{sid}/pending` | Stop active steps; with `?turn={id}` — only one |

Check without external calls: from `backend`, run `python -B -m unittest -v test_swarm`. `pgserver` is needed for a temporary PostgreSQL; the provider is mocked.

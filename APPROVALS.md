# Approving an outgoing message

**Owner only, one personal Telegram chat only.** The API server uses the existing `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Specify the positive numeric ID of the owner's personal chat, verify it yourself, and start a conversation with the bot. If the settings are missing, or the ID is a negative group or channel ID, sending is disabled. The server does not verify the recipient's identity through Telegram. The [status notification](NOTIFICATIONS.md) settings are not consent to transfer text.

1. In the current chat, choose a finished reply from the last 30, keep the fragment you need, or enter your own text (1–4096 characters). Edited text that is not an exact fragment of the reply is saved as a standalone draft.
2. Click "Create request without sending". In the "Under review" section, read the entire text, including the scrollable part, and check the recipient ID. Do not transfer passwords, tokens, or other people's personal data. Viewing and creating a request do not contact Telegram.
3. To send, check the consent box for exactly the request you want and click "Send". Or reject the request. After 15 minutes without a decision, it expires. To fix it, reject the original request and create a new one: saved text cannot be edited. Up to 20 active requests per chat.

Exactly the text shown is transferred, with no title, history, markup, files, or link preview. A single HTTPS POST to `api.telegram.org` (`sendMessage`) is used, with no redirects. Telegram itself may change how the text is displayed, for example by highlighting links. There are no arbitrary commands, addresses, or background sending.

## Decisions and failures

The log shows up to 50 records together with active requests. PostgreSQL stores a snapshot of the text and recipient, the source, creation and expiry times, decision time, result, and attempt completion time. Active records come first. Expiry is computed from the PostgreSQL clock; there is no background handler. The log is not storage protected from a database administrator. Records and text are kept until the chat is deleted and may end up in a backup. Protect the database and backups; do not enable logging of HTTP bodies, SQL parameters, or TLS client debugging. The module does not write the token, the URL with the token, network exceptions, or Telegram responses to the log.

- `pending` — no decision yet; `expired` — the deadline has passed; `rejected` — rejected by the owner.
- `sent` — Telegram confirmed receipt for the specified chat, not that it was read. `failed` — Telegram explicitly refused.
- `unknown` — the decision is already recorded, but there is no confirmation. The attempt may still have been running, may have been interrupted before sending, or may have finished without a response. **Check Telegram and refresh the log. Do not resend.**

The server locks the request row and checks the deadline and the HMAC binding the request to the chat, source, text, deadline, bot, and recipient. After the bot or recipient changes, old consent cannot be used. Before the network call, the server records `unknown` in a separate transaction. Neither a repeated click, nor a parallel request, nor a restart will repeat the attempt. This is not a delivery guarantee. In the same app chat, you cannot create an identical request for the same recipient while a `pending` or `unknown` record with that text exists. Deduplication does not extend to different text, a different app chat, or restoration from an old backup.

## Integration and API

`approvals.init(c)` creates the table and index; `approvals.install(app, db, owner)` adds routes with a single owner check. The UI is `<Approvals chatId={chatId} />`. The call `approvals.create_draft(c, cid, body) -> str` saves only the request in the caller's transaction and returns its ID; if the configuration is unavailable, it raises `HTTPException(409)`.

Relative to `/api/approvals/{cid}`:

- `GET` → `{destination, jobs, records}`. An active request has `seal` and `can_send`. `GET /jobs/{jid}` → `{body}` only for a `done` job in the current chat.
- `POST` with `{body, job_id?}` → `201 {id}`. When `job_id` is passed, the text must be an exact fragment of the result.
- `POST /{id}/confirm` with `{seal, consent: true}` or `POST /{id}/reject` with `{seal, consent: false}` → `{status}`. Unknown fields and consent type substitution are not allowed. Do not repeat the POST if the response is lost.

Check from the `backend` directory: `python -m unittest -v test_approvals` (local `pgserver`, HTTPS fully mocked).

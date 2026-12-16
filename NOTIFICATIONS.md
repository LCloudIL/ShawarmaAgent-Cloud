# Task completion notifications

By default both channels are off. In the settings of an existing chat, the owner can enable Push on the current device and/or Telegram. For each completion with status `done` or `failed`, only a success or error message arrives. Neither the text, the chat title, nor task identifiers are sent. Tapping Push opens the main page without bypassing app sign-in.

## Server setup

Set the variables **identically in the API and the worker** through a closed environment store and restart them. Do not specify them in the frontend build. Leave an unneeded channel unconfigured.

- `VAPID_PRIVATE_KEY` — a P-256 private key, 32 bytes in base64url without padding. The public part is computed automatically. `VAPID_SUBJECT` — an administrator contact like `mailto:admin@example.org`, visible to the Push service. The `pywebpush` 2.x package with `py-vapid` and `cryptography` is used.
- `TELEGRAM_BOT_TOKEN` — the bot token obtained from BotFather. `TELEGRAM_CHAT_ID` — the numeric ID of the single recipient. Start a dialog with the bot or add it to the needed group with permission to send messages. **All enabled chats use one recipient**; when changing the addressee, check the settings of all chats. Incoming commands and webhooks are not used.
- `SECRET_KEY` — the existing application key; subscription encryption in the DB depends on it. After changing the key, disable and re-enable subscriptions. When changing the VAPID key, additionally reset the subscription in the browser.

Example of creating a key once on a trusted server with dependencies installed (from a closed directory, do not add the file to Git):

```sh
(umask 077; set -C; python - <<'PY' > vapid.env
import base64
from cryptography.hazmat.primitives.asymmetric import ec
key = ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value
print('VAPID_PRIVATE_KEY=' + base64.urlsafe_b64encode(key.to_bytes(32, 'big')).decode().rstrip('='))
PY
)
```

## Limits and log

Push requires HTTPS, an active service worker with `frontend/push-worker.js` added, and explicit user consent. On iOS 16.4+, open the app installed via “Add to Home Screen”. Only HTTPS on the standard port at `fcm.googleapis.com`, `updates.push.services.mozilla.com` and `web.push.apple.com` is supported. Telegram is sent only via `api.telegram.org`. Redirects are not followed. Do not enable request-body logging or detailed network traffic tracing.

Disabling Push removes the device binding only for the selected chat, without affecting other chats. Signing out by itself does not remove the subscription. For a lost device, disable Push on all devices in each selected chat.

After the result is recorded, the worker calls `notify.deliver(db, job_id, status)` outside the transaction. One attempt per task and recipient is recorded in `notification_deliveries`. The last five records are available in the interface: `sent` — accepted by the service, not a guarantee of reading; `failed` — error; `expired` — Push returned 404/410 and the binding was removed; `pending` — attempt started, result unknown. There is no auto-retry: if the worker stops, misses or unfinished records are possible. Cancellation and tasks without a `deliver` call do not create notifications.

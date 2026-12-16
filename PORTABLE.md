# Transferring data between PWA installations

"Studio → Data transfer" creates an **encrypted copy of user data**, not a server image. Disaster recovery requires a [PostgreSQL backup and a separate copy of the configuration](DEPLOY.md). Native `.minisbak` files are read by the separate local utility `backend/minisbak.py`; they are incompatible with `.pwabackup`.

## Procedure

1. Sign in as the owner on the source server. On the "Save" tab, choose all chats with the library, the current chat with its local entries, or only the shared library. For a single chat, open it first. Shared entries are not included in a single-chat copy.
2. Enter a separate long random passphrase twice (12–256 characters; spaces are significant). Download the `.pwabackup` and store the password separately. There is no password recovery. Do not use your PWA sign-in password.
3. First make a full backup of the target installation. Sign in to it as the owner, open "Transfer", choose the file, and enter the password. "Check the archive" **does not modify the database**. Verify the entry counts and the names shown (up to five chats and five spaces). Do not import an archive of unknown origin: encryption verifies integrity, not the author's identity.
4. Only the "Add new records" button confirms the import. After 15 minutes, after signing in again, or after an API restart, check the archive again. If the connection drops, check the same file again: re-importing the same snapshot does not add duplicates.
5. Check the chats and files in "Spaces", especially if there are more than 500 tasks — the main window shows the latest 500 in the order they were written on the target server. Review the memory and skill texts before enabling them manually.

## What changes

- The import only adds entries. All identifiers are assigned anew; links between spaces, chats, history, files, and the local library are restored inside the copy. Matching names do not merge entries. Several different archives with partially shared history can create duplicate chats and spaces. This is not synchronization.
- Space and chat names, order, dates, and the texts of prompts and replies are transferred, along with the JPEG bytes saved in the PWA (not the phone originals), the bytes of PDF/TXT/MD/CSV/JSON/DOCX/XLSX files, and upload dates. File previews are re-extracted under the [upload rules](SPACES.md). Selected excerpts are not transferred. Memory and text skills are restored **disabled**, with their original scope and matching mode.
- The import does not call the model, tools, notifications, or the queue. The `done`, `failed`, and `cancelled` states are preserved. Pending and running tasks are recorded as cancelled without an interim reply; work on the source server is unaffected. After a new message from the owner, completed exchanges can enter the model context under the usual chat rules.
- `/sh`, `/js`, and `/python` tasks, their results, sources, and lab data are excluded. Chat titles starting with such a command are replaced with "Untitled chat". There are no API settings, profiles, system instructions, keys, credentials, sessions, subscriptions, automations, browser scenarios, schedules, vectors, or service logs. **The contents of messages, ordinary tool replies, titles, files, and notes are not edited to look for secrets**: a manually entered password or code fragment can remain in them as text.

## Limits and protection

- The archive is at most **15,000,000 bytes**. At most 100 spaces, 1,000 chats, 10,000 tasks (prompt up to 16,000, reply up to 50,000 characters), 2,000 library entries, 200 per scope. Up to 500 photos (sides up to 1,600, up to 100 million pixels in total), 500 files, of which up to 10 PDFs, 20 files per chat, up to 5 MiB per attachment, up to 4 million characters of extracted text in total. The target installation's limits also apply: 100 spaces in total, 500 files / 100 MiB, and 200 shared entries. Exceeding a limit is an error, not archive truncation. Choose a single chat or use a full backup.
- The password and data are processed **on the server**. Use trusted installations over HTTPS; do not log request and response bodies in proxy or diagnostic logs. The password is sent in the POST body, not in the URL or headers; it is not stored by the module and is not returned in errors. The archive and key are processed in memory. Encrypting the archive does not encrypt the database, the browser, or RAM.
- Format v1: `SHAWARMA-PWA` (ASCII), byte `01`, 16 random salt bytes, 12 random nonce bytes. The entire header is authenticated as AAD. Then AES-256-GCM with a 16-byte tag, with the key derived from the UTF-8 password via scrypt (`N=131072, r=8, p=1`, 32 bytes; about 128 MiB for the KDF alone). The parameters are fixed and are not set by the archive. One transfer request at a time per API process; a parallel one gets a 429.
- Inside are flat UTF-8 JSON objects, one per line (up to 400,000 bytes including LF); after a `job` or `file` line come exactly `size` raw bytes. There is no decompression, code execution, or writing to paths from the archive. The GCM tag is verified first, then fields, references, statuses, names, images, file types, and sizes. Text, even if it contains instructions, remains data. This is not an antivirus check.
- `POST /api/portability/{export,preview,import}` is owner-only. `application/octet-stream`: the first line is JSON with the `password` and parameters, up to 4,096 bytes including LF; for preview and import, the archive itself follows, without Base64. At most 15,004,096 bytes per request, below the 16 MB proxy limit. Export accepts `scope` (`all`, `chat`, `global`) and `chat_id` (a string for `chat`, otherwise `null`). Preview accepts only the password. Import resends the file with the password, `confirm: true`, and the `expires` and `token` from the preview. The HMAC is bound to the exact file, session, and expiry. The preview key is random per process: with several processes, both requests must be pinned to one process.
- Export reads a consistent PostgreSQL snapshot. Import re-checks the contents and quotas under locks and adds the entries and the unique SHA-256 of the plaintext snapshot to `portable_imports` in a single transaction. An error rolls back both the data and the marker. Repeating identical contents, even after a password change, does not recreate entries, including ones manually deleted after the transfer.

Local check with a temporary PostgreSQL and synthetic data: from `backend`, run `../../v/bin/python -B test_portability.py` (requires the API dependencies and `pgserver`).

Format v1 transfers the originals of compatible files but does not preserve one-off task excerpts `doc_parts`, browser observation history, schedules, privacy settings, or connection profiles. The authorization volumes `chatgpt_state` and `copilot_state` are copied neither into the portable archive nor into the PostgreSQL dump. After moving, reconnect the services. Protect the service volumes separately.

### Version 0.5

The portable copy includes active documents and saved OCR/Autopilot results as ordinary files. Folder layout, trash, versions, folder watching, the tool log, and lab sessions remain only in the full PostgreSQL backup.


## Note for 1.0.0-rc.1

A `.pwabackup` archive does not replace a full PostgreSQL backup: mission tasks, sub-agent sessions, restore points, skill versions, and approval decisions are not transferred separately as working state. Their textual traces can remain in history or saved documents.

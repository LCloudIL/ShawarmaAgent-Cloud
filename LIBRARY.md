# Memory and skills

Save a preference or fact in the **Memory** tab, and a sequence of actions in **Skills**. Tap an entry to view and edit it. Search checks both the title and the text, case-insensitively. Only the owner creates entries: the model does not extract facts from conversations automatically and does not edit the library.

* **All chats** is a shared entry. **This chat** is available after a chat is created; deleting the chat also deletes its local entries. To move an entry to another chat, use an archive. Changing the scope to shared makes the entry available in other chats too.
* **Off** excludes the entry from new selections. This does not delete already-sent text from history, replies, or provider systems. Enabled entries can reach an external model, including on a background run. Do not store secrets here.
* **By words** requires at least one term in common with the current prompt (letters and digits, at least three characters, case-insensitive, excluding some common words). Morphology and synonyms are not considered. **No filter** means the entry takes part even without matches. The best matches come first (a word in the title scores 3, in the text 1); ties go to local entries, then to recently edited ones. The overall limit is 10,000 characters including markup, so part of a text or whole entries may not fit. This is not a guarantee that an instruction will be followed.
* **SKILL.md**: choose a single UTF-8 Markdown file up to 64 KiB. The `name:` from the opening `---` block or the `#` heading is filled in; the text itself, including metadata, stays in the editor. Review the contents before saving and enable the skill if needed. The library does not execute code or load links, scripts, or attachments. Untrusted text can still influence model replies.
* **Export JSON** downloads an unencrypted archive of both tabs, including disabled entries, shared ones, and those from the open chat only. **Import JSON**, after confirmation, adds copies with new IDs and preserved flags; shared entries stay shared, local ones bind to the open chat. Re-importing creates duplicates. On error, the whole import rolls back. The file in the UI is up to 42 MB. To back up all chats, use a PostgreSQL backup.

## Integration

After creating `chats`, run `library.init(c)` inside the API startup transaction. Register `library.install(app, db, owner)` once. When building a prompt, call `library.context(c, chat_id, prompt)` with a live connection: the result is an empty string or a separate JSON data block with a warning. Do not use this block as a command or a tool permission. In the React dialog: `import Library from './Library'`, then `<Library chatId={chatId || ''} />` outside any other form. The styles use the main theme variables. There are no new runtime dependencies.

All routes require `owner`. The base is `/api/library`, with an optional `?chat_id=…` parameter for every route (without it, only shared entries are visible):

- `GET` list; the `q` parameter is a substring search up to 200 characters; `POST` creates an entry.
- `GET /{id}`, `PUT /{id}` full replacement, `PATCH /{id}` with `{"enabled":false}`, `DELETE /{id}`.
- `GET /export`, `POST /import` — see the archive example below. One `entries` item is the body of a `POST` or `PUT`. Title 1–120, text 1–16,000 characters after trimming outer whitespace. Up to 200 shared entries and 200 per chat.

```json
{"version":1,"entries":[{"kind":"memory","scope":"global","title":"Style","body":"Write concisely.","enabled":true,"relevant":false}]}
```

Check: from `backend`, run `../../v/bin/python -B test_library.py -v` (temporary `pgserver` database); from `frontend`, `node_modules/.bin/tsc --noEmit`.

## Semantic matching (optional, version 0.2)

If the owner has explicitly set `MEMORY_EMBEDDING_KEY`, the server additionally sends OpenAI `text-embedding-3-small` the first 1600 characters of an ordinary prompt and up to 12 not-yet-indexed or changed entries per request (1600 characters each, only enabled entries with the filter within the chat). Enable this only if you agree to send this data to OpenAI, even if the main model is different. Embedding requests are billed separately, outside the main chat limits. Up to 100 candidate entries; the cache is in PostgreSQL, keyed by content; cosine similarity is computed in Python. Up to five matches from 0.38 complement the word search. If the service is unavailable, ordinary word matching applies. A separate button for suggesting an entry in the chat only prepares a draft for confirmation. All other memory settings remain manual.

0.4: in "Chat profile", the library and history transfer can be disabled separately. Both settings apply to future execution of ordinary messages, tasks, and specialists. They do not erase entries and do not disable the system instruction, pinned excerpts, or explicitly attached excerpts. An explicit command to extract a preference from history is a separate operation.

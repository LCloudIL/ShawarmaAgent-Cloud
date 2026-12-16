# Skill bundles

A bundle belongs to one chat. **New bundle** opens the editor: specify a title and the `SKILL.md` instruction, and add reference texts if needed. You can write manually or read UTF-8 files from the device. Saving, importing and restoring do **not enable** the skill and do not change the currently active version.

1. Open the bundle and check all files. Text is shown literally: no HTML, YAML processing, link following, or script/command execution. Do not add secrets. Untrusted text can influence responses.
2. Click **Enable v…** and confirm. In "Memory and skills", one enabled `skill` entry appears for this chat only, matched by relevance. The instruction comes first, then the references in order, with file headings. Enabling again updates the linked entry. The chat profile and the overall context budget of the [library](LIBRARY.md) still apply: a match and delivery of the whole bundle are not guaranteed. Texts may be passed to an external model and, if configured, to an embedding service.
3. **Version history** shows dates, titles and rollback sources. Any version can be viewed or downloaded. **Restore** creates a new version without erasing intermediate ones. To apply it, separately confirm enabling.
4. **Disable** leaves the library entry disabled. The toggle in the library itself also works. If the entry's title, text, type, filter or scope were changed manually, the bundle will not overwrite or delete the differing entry. Check it separately: on the next enable, a new copy is created. Deleting a bundle erases its history and the linked unchanged copy. Deleting a chat deletes its bundles. These operations do not retract data already sent.

## Transfer

JSON is an unencrypted snapshot of **one selected version**. Without identifiers, history, scope or the enabled flag. Import creates a separate v1 bundle in the open chat. Re-importing creates a duplicate. Do not confuse this format with the library archive (which holds only ordinary entries). Preserving the full history requires a PostgreSQL backup.

```json
{
  "format": "pebble-skill-1",
  "title": "Sales summary",
  "files": [
    {"name": "SKILL.md", "text": "Compare sales with last week."},
    {"name": "references/units.txt", "text": "Amounts in dollars, changes in percent."}
  ]
}
```

Up to 50 bundles per chat, up to 100 versions per bundle. UTF-8 JSON up to 128 KiB. Title 1–120 characters. The first file `SKILL.md` up to 8,000 characters, then up to 8 files `references/name.md` or `.txt`, up to 4,000 each. The name without extension: 1–60 Latin letters, digits, `_` or `-`, with no repeats regardless of case. Together with `## filename` headings and separators — up to 9,000 characters. Empty texts, extraneous fields, duplicate JSON keys, nested paths and executable extensions are not accepted. No ZIP, filesystem or execution tools are used.

## Wiring and API

Enable `bundles` in the module list after `library`: `bundles.init(c)` in the startup transaction after `chats` and `library_entries`, `bundles.install(app, db, owner)` once. React: `import Bundles from './Bundles'` and `<Bundles chatId={chatId || ''} />` outside other forms. No new dependencies.

Base `/api/bundles`; every route requires `owner` and a `chat_id` parameter. Changing an existing bundle requires `base` — the current `head` version number (409 on conflict). All parameters except the bundle JSON are in the query string.

- `GET` — list; `POST` and `POST /import` — create from the JSON above.
- `GET /{id}` — content and history; `GET /{id}/export` — portable JSON. The optional `revision` selects a version, otherwise the current one.
- `PUT /{id}` — a new version from JSON; `POST /{id}/rollback` — a new version from an earlier `revision`.
- `POST /{id}/activate` — enable the current version; `POST /{id}/deactivate` — disable the linked copy; `DELETE /{id}` — delete the bundle with its history and linked copy.

Verify from `backend`: `../../v/bin/python -B test_bundles.py -v` (an isolated temporary `pgserver`).

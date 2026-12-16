# Chat files · 0.5

In Studio, open the file manager for the chat you need. These are the same documents as in "Spaces" and under the paperclip. A saved TXT after OCR, or another result written to `space_files`, is available immediately, with no import. If the manager was already open, click "Refresh list". Working with files makes no model requests.

- **Create or upload.** "Text" creates a TXT, MD, CSV or JSON file. When you upload via "Upload", the document appears without a folder. PDF, DOCX and XLSX are also accepted, with the same checks as in [Spaces](SPACES.md). Limits: from 1 byte to 5 MiB, 20 active files per chat, up to 500 files and 100 MiB of source data in total.
- **Find and organize.** Search is a literal substring in the name or the saved preview text (up to 100,000 characters), within the selected folder, all chat files, or the trash. To search all subfolders, choose "All files": in an open folder, search and the counter cover only its own documents. In a file card, choose "Name and folder" to change the name, folder or chat. The extension is preserved. Identical names in the target folder are forbidden on move or copy, case-insensitively. The old uploader may create same-named documents: they have different identifiers.
- **Folders.** Open a folder and click "Folder": the parent is chosen automatically and can be changed. Click a path segment above the list to return to the level you need. The folder list shows full paths. "Root" shows top-level folders and files without a folder. Up to 32 folders per chat, at most 8 levels. A name is up to 60 characters, without `/`, `\`, `.` or `..` as a path. Sibling folder names must not match case-insensitively; in different branches they may repeat.
- **Move a folder.** Open it, click the pencil next to the folder list, change the name or parent folder, and save. "Root" moves the folder to the top level. Nested folders, documents and versions are preserved. Moves are allowed only within this chat; you cannot choose the folder itself, its descendants, or a place where any branch would exceed the depth limit. Only folders without active files and subfolders can be deleted.
- **Autopilot.** The "AI" and "Auto" marks apply to one specific folder, not to its subfolders. The rule stays with the folder when it is moved or renamed. When a document is saved or returned to an "AI" folder, the interface asks for confirmation: the text may be sent to the model. Refresh the list from time to time if you change rules in another window.
- **Copy.** Specify the destination chat and folder. Only the current version is copied, without the quote. Moving to another chat preserves versions but removes the quote. Previously sent messages and their snapshots do not change.
- **Edit.** The editor works with full TXT, MD, CSV or JSON up to 100,000 UTF-8 bytes. For other files only the extracted text is shown; the download arrow downloads the original. Saving changed text disables the quote and keeps up to five previous snapshots of the source bytes. Choose a snapshot in "Version history", check the text and click "Restore version". Restoring also saves the previous state. Editor changes are not saved automatically; before leaving Studio, click "Save". If the document changed in another window, copy the unsaved text before refreshing.
- **Trash.** The file and its history move to a separate `drive_trash` table and disappear from documents, active-file search and context. There is no automatic cleanup. Total capacity is 50 files or 25 MiB of source data, separate from active files. Overflow does not delete old entries. Empty the trash in the respective chats. "Restore" brings the file with its history back to the original folder if it exists, otherwise without a folder. The name can be changed on conflict. The quote is not re-enabled. **Deleting from the trash is irreversible**, including versions. Deleting a chat row from the DB also cascade-deletes its files, folders and trash. This does not erase existing backups, copies in other chats or in the lab, or text in old messages. A portable export of active documents is no substitute for a full PostgreSQL backup with folders, versions and trash.
- **Lab.** "To lab" creates a separate file in the saved area of the same chat. For a large original, choose the `.txt` preview text: up to 64 KiB is copied, cut at a whole UTF-8 character boundary. The [lab](LAB.md) limits apply — up to 16 files of 64 KiB each, 256 KiB in total. "From lab" copies a file only from the saved area, not from an arbitrary run. For source code you can choose a name with `.txt` if the content is plain UTF-8. The document uploader checks apply. Copying does not run code, overwrite anything, or create synchronization. If the area has changed, refresh the list and retry.

## Wiring and API

Wire up `drive.init(c)` and `drive.install(app, db, owner)` after `spaces` and `lab`. In Studio, the default export `Drive` takes `chatId: string`. For the old `DELETE /api/spaces/chats/{cid}/files/{fid}`, inside the existing `with db.begin() as c:`, before the direct DELETE add:

```python
if handler := getattr(app.state, "drive_trash", None):
    return handler(c, cid, fid)
```

With Drive installed, this redirects deletion to the trash. Standalone Spaces without the hook still deletes permanently. The old request does not pass a revision; the new interface always uses it.

All requests require an owner session. Base path `/api/drive/{cid}`. The `rev` value is an opaque PostgreSQL row-version string (`xmin`), only for checking changes between read and write; do not store it separately for long-term use. On conflict — 409; if the record is absent in the given chat — 404. A `null` folder means "No folder". The `drive.init` migration adds `drive_folders.parent`: existing folders stay at the root and their identifiers do not change. Links are by identifier, not by path.

| Method and path | Body or result |
| --- | --- |
| `GET ?term=…` | `files`, `trash` (metadata, including `matches`), `folders:[{id,name,parent,rev,watch}]`, `max_depth`, `lab:{version,files}`. No document bodies. |
| `POST /folders` | `{name,parent?}` — without `parent` or with `null`, creates a folder at the root |
| `PATCH /folders/{id}` | `{rev,name?,parent?}` — at least one change. If `parent` is omitted, the location is preserved; `null` moves it to the root |
| `DELETE /folders/{id}?rev=…` | No body; a non-empty folder — 409 |
| `POST /files` | `{name,folder,text}` |
| `GET /files/{id}` | `rev,text,editable,history,…`; `?version={vid}` to read a snapshot |
| `PUT /files/{id}`, `POST /files/{id}/versions/{vid}` | `{rev,text}`, or `{rev}` to restore |
| `PATCH /files/{id}`, `POST /files/{id}/copy` | `{rev,chat,folder,name}` — move with rename, or copy |
| `DELETE /files/{id}?rev=…` | To the trash |
| `POST /trash/{id}`, `DELETE /trash/{id}?rev=…` | `{rev,name}` to restore; DELETE permanently |
| `POST /files/{id}/lab`, `POST /lab` | `{rev,version,name,preview}` to the lab, or `{version,source,name,folder}` from it |

Upload and download use `POST /api/spaces/chats/{cid}/files` (`multipart`, `file`) and `GET /api/spaces/chats/{cid}/files/{id}?download=true`. The chat list is `GET /api/spaces`. Writes are serialized with the uploader's shared `pg_advisory_xact_lock(394222)` and chat locks. The lab is checked via `lab._current` and `lab.checked_files`. Tests: `python -m unittest test_drive` from `backend` with a local `pgserver`.

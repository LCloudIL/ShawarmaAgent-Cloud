# From ShawarmaAgent / Minis to ShawarmaAgent Cloud: local `.minisbak` import

This is a **one-way transfer of part of the data** from a regular native `minisbak/1` copy, not synchronization, phone cloning, or server restore. There is no reverse `.minisbak` export. For another PWA instance see [PWA transfer](PORTABLE.md); for the whole database see [backup and restore](RECOVERY.md).

## Procedure

1. On the source device, create a separate copy of **your** data. Select only the chats, memory, skills, and shared files you need. Exclude providers, MCP, environment variables, and credentials. Keep the original until verified. Do not upload the archive to a chat, Git, a web form, or project storage. Even a plain ZIP may contain readable keys.
2. Check the copy on a trusted machine. Without flags, no database, API, Redis, or network is needed. Python 3.9+ and the installed [backend dependencies](backend/requirements.txt) are required; for PDF use Linux. In the `backend` directory:

   ```sh
   python -B minisbak.py /protected/folder/export.minisbak
   ```

   You get a JSON `preview` with numbers, without names, texts, or file contents. `chats` counts shared-file chats; `turns` are question/answer pairs, not the number of source messages. `memory` and `skill` are library entries after splitting, `file_bytes` is the size of accepted documents. Watch `omitted_messages`, `nontext_parts`, `missing_folders`, `empty_notes`, `ignored_skill_assets`, `skipped_files`, `over_chat_limit`. Zero skip counters may be absent. Unknown sections outside the supported categories are not counted.
3. Write only on the host where the target **local** database runs. First start this API version to create the tables, verify a database backup per the [instructions](RECOVERY.md), and agree on a work pause: writing briefly locks table changes. For Compose from the project root with local Docker and an already built image (do not use a remote context):

   ```sh
   ./backup.sh create
   # Absolute path outside the project. Container UID 10001 needs read access to this file only.
   SRC=/protected/folder/export.minisbak
   docker compose run --rm --no-deps --pull never -v "$SRC:/input.minisbak:ro" api python -B minisbak.py /input.minisbak --check-db
   # Only after checking would_insert and the backup:
   docker compose run --rm --no-deps --pull never -v "$SRC:/input.minisbak:ro" api python -B minisbak.py /input.minisbak --apply
   ```

   Do not open the file to all users for the container's sake. Instead of Compose, you can run the same flags on the host from `backend` if the trusted environment already has `DATABASE_URL` with the `postgresql+psycopg` driver and an address of `127.0.0.1`, `::1`, `localhost`, or a Unix socket `?host=/absolute/directory`. The name `db` is **only** for the local Compose network. Do not set `PGHOSTADDR`, `PGSERVICE`, or other URL parameters. The importer does not create tables and does not load `.env` by itself.

   For a selection, add the same flags at every step, e.g. `--only chats --only memory`. Available: `chats` (with folders and chat files), `memory`, `skills`, `shared_files`. All four are processed by default. `--check-db` is read-only: `would_insert` accounts for existing IDs and quotas at check time. It is not a space reservation. `--apply` re-checks the file and database and adds rows in one transaction (`inserted`). If there is an error, do not consider the import complete: repeat `--check-db`.
4. After writing, repeat `--check-db` with the same file and selection: `would_insert` should be zeros. Verify folders, several conversations via full history, file contents, and disabled library entries. To undo the whole transfer, use the pre-verified database restore, accounting for the loss of later changes. Do not delete the only copy of the source backup.

## What exactly is transferred

| Source | Representation and limits |
|---|---|
| `data/folders.jsonl`, `sessions.jsonl` | `FolderV2` → space (name up to 100 characters), `SessionV2` → chat (up to 64, empty title → `Minis`), `folderId`, `updatedAt`. Both `d.session` and the old flat `d` are supported. No pins, model bindings, child-session hierarchy, or memory settings. A missing folder leaves the chat without a space. |
| `data/messages.jsonl` | `MessageV2`: `user` and `assistant`, only `parts[].type=text` / `value`. Order by `sortOrder`, time (`createdAtMs` takes priority over `createdAt`), ID. Text parts are joined with a newline. A new question opens a pair; consecutive answers are merged with a blank line; an answer without a question gets an empty prompt, a question without an answer gets an empty result. The time of the pair's first message is kept. No separate answer time, reasoning, tokens, tools, media links, or compaction summaries. Empty messages and texts starting with `[escaped: system-reminder>`, `(Interrupted mid-task`, or `(A scheduled task fired` are skipped. Pairs are written as `done`, with no queue, commands, notifications, or automation triggers. |
| `data/memory/**/*.md` | Including `GLOBAL.md`, `SOUL.md`, and UTF-8 diaries. These are notes, not system instructions. The name relative to `memory/` becomes the title. Icons and other file formats are not transferred. |
| `data/skills.jsonl`, `skills/<id>/SKILL.md` | `SkillV2.name` and `body`; if there is no non-empty body (e.g. Android), the whole indexed `SKILL.md` is taken, including front matter; the title is the ID. No package installation, code, resources, triggers, source URLs, or activation flags. |
| `files.index.jsonl` → `blobs/<first 2 hex>/<sha256>` | Documents `chats/<id>/…` go to the corresponding chat's files; `shared/…` go to separate chats "Minis · Shared files N", 20 each. No subdirectories, only the final name; identical names with different paths can coexist. Original dates, permissions, directory structure, and the link between a file and a specific message are not restored. Model fragments are empty. |

**Repeating is not updating.** Stable 32-digit hex IDs are derived from the type and source ID; for memory and files, from the path; for text parts, also from the offset. The shared-file group number depends on index order. `backup_id` is not used. An existing chat is skipped **entirely**, together with its messages and files, even from a fresher archive. Unknown IDs may be added. Existing spaces and library entries are not overwritten. Matching names or text under different IDs does not remove duplicates. Deleted rows may reappear on re-import; a deleted message in a remaining chat is not restored separately. Do not use this mode to merge different versions of the same dataset.

## Security and limits

- The program does not extract the ZIP tree to disk, does not call models, and does not open `secrets.json[.enc]`, provider configurations, MCP, environment variables from the archive, or authorization data. Hidden components and obvious names like `passwords.txt`, `secrets.md`, `api_key.txt` are excluded from document names/paths. **This is not scrubbing text of secrets.** Check yourself that messages, memory, skills, and files contain no confidential strings or unwanted instructions. Notes and skills are global and **disabled** until manually reviewed. If you continue an imported chat, the regular history mechanism may pass texts to the model provider. PostgreSQL stores accepted data without importer-level encryption.
- Plain ZIP: the SHA-256 from `manifest.json` is verified for used components; for selected blobs, also the size and hash of the source file. This is not proof of origin. Unused components are not unpacked or content-checked. Encrypted `minisbak-enc/1` requires `manifest.mac` with an HMAC of the raw manifest bytes and the standard PBKDF2-HMAC-SHA256 (600,000, 16-byte salt). The `cryptography` library's [PBKDF2/HKDF](https://cryptography.io/en/latest/hazmat/primitives/key-derivation-functions/) and [AES-GCM](https://cryptography.io/en/latest/hazmat/primitives/aead/) are used; `MBK1` segments are verified bound to path and number. Only a one-time hidden input by the owner in a local TTY on each run. Do not pass the password in arguments, variables, via pipe, or chat. No support for the old single `manifest_mac`, ZIP passwords, Argon2id, handoff, `min_reader`, or damaged or partial sets. If incompatible, create a new standard copy on the device.
- ZIP with a root `manifest.json`, no archive comment, multi-volume, or ZIP64 EOCD; Store/Deflate. Up to 256 MiB per archive and total unpacked, 65 MiB per component, 4 MiB for the central directory and separately the manifest, 10,000 ZIP entries. Links/special files, duplicate paths, `..`, absolute paths, backslashes, colons, and non-printable characters in paths are forbidden; up to 64 components and 4096 UTF-8 bytes. JSONL: record version `v=1`, consecutive parts `name.jsonl`, `name-0002.jsonl`, and so on, up to 100,000 readable lines total, 2 MiB per line. An unknown version of a selected record stops the import. The archive is processed in memory; RAM headroom beyond the ZIP size is needed.
- [Library](LIBRARY.md): title up to 120 characters, long entries are split into blocks of 16,000 characters, empty blocks are not saved. Up to 200 global entries including existing ones; up to 100 spaces. A memory file up to 5 MiB (for encrypted, including the wrapper). [Files](SPACES.md): only allowed simple names up to 120 characters, TXT/MD/CSV in UTF-8 or a verifiable PDF without a password or active content, up to 100 pages. From 1 byte to 5 MiB, at most 20 per chat (extras are skipped), up to 500 total and 100 MiB including the database. Additionally, a 100 MiB processing limit for selected indexed documents, including fallback `SKILL.md` files and ones rejected during parsing. Files that fail format checks, are marked skipped, or are unsupported are not included. If the total quota is exceeded, narrow the selection or prepare a smaller copy.

## Basis and verification

Checked against the sources `BackupFormat.swift`, `BackupExporter.swift`, `ChatStoreModels.swift`, `BackupCrypto.swift`, and `Android BackupExporter.kt`. Verification: `python -B test_minisbak.py` from `backend`; `pgserver` is additionally required. Tests use synthetic ZIPs and a separate temporary PostgreSQL, not a user archive. They do not prove compatibility with all app releases or the readiness of a specific Docker installation.

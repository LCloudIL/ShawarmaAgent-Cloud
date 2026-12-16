# Scan recognition

In Studio, choose a photo or scan from your device or a PDF from the files of the **current chat**. Specify Russian, Ukrainian, English or mixed mode. For a PDF, set the first and, if needed, the last page. Click “Recognize text”, check digits, names and line breaks, and make edits. Only “Save TXT in chat” adds a new file. Until the text is saved, it is lost when the panel is closed.

Recognition is performed by Tesseract on your server. The browser needs a connection to the server, but the server does not need internet for recognition. OCR does not call AI providers, does not create tasks and does not include the text in context. If you later manually attach the TXT or select a quote for a request, the usual context-passing rules apply. The original in the chat does not change, and with a direct upload the scan is not saved in the database. The preview is plain text without the original layout, tables or accuracy guarantees; it works best with even, high-contrast printed text. Handwriting, rotated pages and complex columns may be recognized poorly.

## Limits and operation

- One file up to 5 MiB. Static PNG, JPEG and WebP: up to 16 million pixels and 8000 pixels per side. Pillow checks the format and frames, applies EXIF orientation and converts the image to a grayscale raster up to 3200 pixels on the long side.
- PDF up to 100 pages, without encryption, links or active content: the same check as for chat files (`spaces.py`), then a `pdfinfo` check. 1–5 consecutive pages at a time. Poppler rasterizes them one by one up to 2600 pixels on the long side. An existing text layer is not substituted into the result.
- Up to 100,000 characters; if it overflows, choose fewer pages. Empty pages are marked separately. The standard chat file quotas apply to saving.
- One processing job per API process. Upload up to 30 seconds, processing up to 60 seconds with process-group termination. A separate Python `-I` process, a private temporary directory cleaned up after processing, a fixed list of environment variables without application secrets, one OpenMP thread. Linux per-process limits: 512 MiB of address space, 16 seconds of CPU, 64 descriptors, 12 MiB per file; the PDF check has lower limits. This is not a separate container or network sandbox.
- Rebuild the API image after updating the Dockerfile: it includes `poppler-utils`, `tesseract-ocr`, the `tesseract-ocr-{rus,ukr,eng}` packages and `fonts-dejavu-core`. Check the models: `docker compose exec api tesseract --list-langs`. There are no migrations or new environment variables.

## Owner API

- `POST /api/ocr` — bytes of one file in the body (not multipart), `Content-Type` is `application/pdf`, `image/png`, `image/jpeg` or `image/webp`.
- `POST /api/ocr/chats/{cid}/files/{fid}` — no body, for an already saved PDF of this chat.
- Parameters of both requests: `language=ru|uk|en|mixed` (default `mixed`), `first=1`, `last` defaults to `first`. Pages are numbered from 1 inclusive. Response: `{"text":"…","pages":12,"first":3,"last":4,"empty":[]}`. `pages` is the total in the document, `empty` lists page numbers where no text was found.
- Explicit saving: `POST /api/spaces/chats/{cid}/files`, multipart field `file`, a new UTF-8 TXT. There is no separate write operation in the OCR module.

## Testing

In a developer environment with backend dependencies installed, the CLI from the Dockerfile and a test `pgserver`: `cd backend && python -m unittest -v test_ocr`. The tests generate images and a scanned PDF without a text layer and use real Tesseract; a temporary PostgreSQL is started to test saving. If the CLI is absent, integration tests are skipped. For a non-standard binary path, use `TEST_OCR_BIN` only when running tests.

See also [Autopilot](INBOX.md) for background PDF OCR and [Files](DRIVE.md).

ZIP snapshot: `screens/ocr.png` — Test image check.

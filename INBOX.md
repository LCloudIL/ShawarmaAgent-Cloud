# Autopilot · folder processing

This is a server-side rule, not a browser macro. The client does not need to stay open. Working PostgreSQL, Redis, API, Celery Beat, and worker are required. For connectivity checks, see [Server status](MONITOR.md). In 0.5 the main installation still requires AI provider configuration, but local rules do not call it.

## Example: automatic recognition of incoming invoices

1. In an existing chat, open **Studio → Files → Folder** and create "New invoices". Remember: each chat has its own set of documents. Actions in another chat do not add data by themselves.
2. Upload a PDF in "Files", open it → "Name and folder", choose "New invoices", and click "Apply". Uploads go to the root by default, so an upload alone will not start anything. For several files, leave free slots for the results.
3. In **Studio → Autopilot**, choose the folder and language. For the first check, leave "No AI" and 1 attempt. Click **Enable rule**. You can now close the app. You can also start with an empty folder and move files in later.
4. After processing, `Summary-….txt` will appear in the file root, and the chat will show the status and page coverage. The Autopilot log contains the original name, status, tools, and result name. Clicking the name opens the file manager. Check scans against the original.

Screenshot in the ZIP: `screens/inbox.png` — the test PDF processing panel.

## Three modes

- **No AI**. For PDFs, the pixels of the first 1–5 pages are recognized (even if there is a text layer); the remaining pages are not read into the result. For other documents, the available preview text up to 100,000 characters is used. The result is TXT. For a photo or an arbitrary page range, use the separate [OCR](OCR.md). Handwriting, blurry pages, and rotated pages are not guaranteed.
- **With a model**. Set your own goal and explicitly allow processing of existing **and future** documents in this folder. Up to 16,000 characters of document text on input. Including context repeats during tool selection, up to 4 requests per document: up to 3 local `calculate`, `stats`, and `clock` operations and the final answer. The main chat's general history, quotes, memory, and instructions are not attached. The profile is checked before each request; if the profile changes, create a new rule. The model is not given access to disk, browser, MCP, or Linux. The result is Markdown up to 45,000 characters. Costs, data retention, and quotas depend on the provider. Send only documents you are allowed to send. Requests already sent are not recalled by cancelling.
- **CSV · Linux**. CSV only, up to 64 KiB. The `compute.yaml` profile is required. The isolated runner receives only one file as `input.csv` and the fixed program [csv_report.py](backend/csv_report.py). The content is not substituted into the program. No model requests. A header and 1–2,000 rows are required, with 2–64 columns of equal width and an unambiguous delimiter: `;`, `,`, or tab. Only plain decimal numbers, without thousands grouping; a single comma or dot means the decimal separator. Empty cells are skipped, and aggregates are not computed for a column that is not fully numeric. Digit-only identifiers are treated as numbers. The program does not determine the meaning of a column, currencies, or units. The TXT summary gives the count of values, sum, mean, minimum, and maximum.

## What happens in the background

The owner enables one rule per folder. Processing goes from earlier additions first, one document per free chat. Checks run about every 20 seconds when the queue is free. For a "file ID + SHA-256 of content" pair within a rule, one job is created. Moving and renaming without changing the content do not re-trigger it. A copy with a new ID is a new file. A new rule also sees previously processed files.

The limit of 1 to 10 attempts is consumed at enqueue time, including cancellation and errors. There are no automatic retries. "Stop" disables watching and cancels the rule's unfinished jobs. An individual job can be cancelled in the chat. If the original changed or left the folder, the stale result is not written. The status and file are recorded in one transaction. Results are separate files with no active quote; they do not spawn new rules, are not forwarded along chains, and do not automatically enter subsequent context. Enabled notifications receive the status, not the content. To re-analyze, stop the rule, separate the documents you need, and create a new one. Previously created files are kept.

The general [quotas](DRIVE.md) apply, including 20 active documents per chat. On overflow, a job may fail after the model request, so leave room in advance. A full database copy preserves rules and the log. A standard restore from a 0.5 backup stops the rules and cancels their unfinished jobs. On restart in the same database, rules are not disabled. A portable archive contains active documents, but not rules, lab states, or the trash.

## Reproducing the tests

- `python -m pytest -q backend/test_inbox.py` — a temporary database, a simulated provider and Linux channel; the CSV program itself is run separately by the Python interpreter in the test directory.
- `UI_CASE=workbench python backend/check_ui.py` after building the frontend and installing the OCR components from the Dockerfile — real Chromium, Tesseract, PostgreSQL, Redis, Beat, and worker. A fixed simulated response to one lab command and a local marker instead of a notification. The folder check is allowed only after the client navigates to a blank page. The PWA is reopened after server-side completion. This does not check phone networking or gVisor operation.

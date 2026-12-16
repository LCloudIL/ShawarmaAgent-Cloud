# Exporting a single response

On a finished response, click **Export response** (down arrow) next to copy. Choose a format. If the browser did not start the download automatically, click the "Download … again" link at the bottom of the window. On a phone the window opens from the bottom; close it with the cross, by tapping outside the panel, or with the Esc key.

| Format | What is saved |
| --- | --- |
| Markdown | The original response unchanged, including markup, links and raw HTML. Open unfamiliar documents in a text editor or a safe viewer. |
| TXT | UTF-8 text. Table columns are separated by tabs. For importing into spreadsheets, XLSX is better. |
| Word | DOCX with standard-level headings, paragraphs, monospace code and tables with a repeating header row. |
| Print / PDF | Opens system printing of just this response. Choose "Save as PDF" if the browser and OS support it. Check page orientation and headers/footers in the preview. |
| CSV | One selected table. UTF-8 with BOM, comma separator, all fields quoted. If everything landed in one column, specify the comma on import. |
| Excel | One XLSX with all tables in order, each on its own sheet with the first row frozen. Values are written as text, not as formulas, numbers or dates. |

### Good to know

- CSV and XLSX need a GFM Markdown table with a header and a separator row. Tables in code blocks, HTML and images are not recognized as data. The header sets the column count: gaps are filled with empty values, extra fields are dropped. In CSV, an apostrophe is prepended before a potential formula, including before negative numbers. For exact string transfer into a spreadsheet, use XLSX.
- Except for the original Markdown, formats simplify formatting: links become captions, images become alt text, lists become bulleted lines. Raw HTML is skipped. Nesting levels, emphasis, formulas and interactivity are not reproduced. For wide tables, XLSX is better than print or Word.
- On a parse error, length over 500,000 UTF-16 code units, more than 100,000 cells in total, or over 16,384 columns, the original Markdown is available. Additional limits: Word — up to 5,000 cells in total and 63 columns per table; Excel — up to 32,767 code units per cell. Large documents are built in memory and may take time.
- Files are built in the browser. Only via the "Save to chat files" button is the file additionally sent to the server into "Spaces". If the browser names the downloaded file `download`, use the name and extension shown in the window, or save it in the chat. The file name and print title may contain the beginning of the passed `title` (up to 48 characters). Check them before sending. Downloading, file sync and the chosen print service depend on device settings.

### Verification

`UI_CASE=scenario python backend/check_ui.py` with a built PWA available. In Chromium, downloading five file types, DOCX/XLSX round-trip, saving XLSX to a chat and text extraction were verified. The system print dialog and a physical phone were not verified separately.

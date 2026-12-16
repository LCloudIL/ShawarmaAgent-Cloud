import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Download,
  FileCode2,
  FileText,
  FileType2,
  Printer,
  Sheet,
  Table2,
  X,
} from "lucide-react";
import type { Nodes } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import gfm from "remark-gfm";
import "./ExportReply.css";

type Props = { text: string; title: string; chatId: string };
type Grid = string[][];
type Block =
  { value: string; heading?: number; code?: boolean } | { rows: Grid };
type Format = "md" | "txt" | "docx" | "pdf" | "csv" | "xlsx";
const parser = unified().use(remarkParse).use(gfm);

function filename(title: string) {
  const name = title
    .replace(/[\p{C}<>:"/\\|?*]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (
    "Ответ" +
    (name ? " — " + Array.from(name).slice(0, 48).join("").trimEnd() : "")
  );
}

// Only text is shared between formats. Never evaluate raw HTML or fetch media.
function inline(node: Nodes): string {
  switch (node.type) {
    case "html":
      return "";
    case "break":
      return "\n";
    case "image":
    case "imageReference":
      return node.alt || "";
    case "footnoteReference":
      return `[${node.identifier}]`;
    default:
      if ("children" in node) return node.children.map(inline).join("");
      return "value" in node ? node.value : "";
  }
}

function parseReply(text: string) {
  const blocks: Block[] = [];
  const tables: Grid[] = [];
  let cells = 0;
  function visit(node: Nodes, prefix = "") {
    switch (node.type) {
      case "table": {
        const width = node.children[0].children.length;
        // Limit expansion of short (ragged) rows before padding to the GFM header.
        cells += width * node.children.length;
        if (cells > 100_000 || width > 16_384) throw Error();
        const rows = node.children.map((row) =>
          Array.from({ length: width }, (_, i) =>
            row.children[i] ? inline(row.children[i]) : "",
          ),
        );
        tables.push(rows);
        blocks.push({ rows });
        break;
      }
      case "root":
      case "listItem":
      case "footnoteDefinition":
        node.children.forEach((child, i) =>
          visit(
            child,
            i
              ? ""
              : node.type === "footnoteDefinition"
                ? `[${node.identifier}] `
                : prefix,
          ),
        );
        break;
      case "blockquote":
        node.children.forEach((child) => visit(child, "│ "));
        break;
      case "list":
        node.children.forEach((item, i) =>
          visit(
            item,
            item.checked != null
              ? item.checked
                ? "☑ "
                : "☐ "
              : node.ordered
                ? `${(node.start ?? 1) + i}. `
                : "• ",
          ),
        );
        break;
      case "definition":
      case "html":
        break;
      case "thematicBreak":
        blocks.push({ value: "———" });
        break;
      default:
        blocks.push({
          value: prefix + inline(node),
          heading: node.type === "heading" ? node.depth : undefined,
          code: node.type === "code",
        });
    }
  }
  try {
    if (text.length > 500_000) throw Error();
    visit(
      parser.parse(
        text.replace(
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,
          "",
        ),
      ),
    );
    return { blocks, tables, cells, warning: "" };
  } catch {
    return {
      blocks: [],
      tables: [],
      cells: 0,
      warning:
        "Не удалось разобрать ответ или превышен лимит размера. Сохраните исходный Markdown.",
    };
  }
}

function csv(rows: Grid) {
  function quote(value: string) {
    // Quote every field and neutralize formula starters even after invisible characters.
    const prefix = /^[\s\p{C}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value)
      ? "'"
      : "";
    return `"${prefix}${value.replaceAll('"', '""')}"`;
  }
  return new Blob(
    ["\ufeff", rows.map((row) => row.map(quote).join(",")).join("\r\n")],
    { type: "text/csv;charset=utf-8" },
  );
}

async function xlsx(tables: Grid[]) {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  tables.forEach((rows, i) => {
    const sheet = book.addWorksheet(`Таблица ${i + 1}`, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    // Use only string cells, never formula objects or hyperlinks.
    rows.forEach((row, index) => {
      const line = sheet.addRow(row);
      line.numFmt = "@";
      line.alignment = { vertical: "top", wrapText: true };
      if (!index) {
        line.font = { bold: true, color: { argb: "FFFFFFFF" } };
        line.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF423329" },
        };
      }
      row.forEach((value, j) => {
        const column = sheet.getColumn(j + 1);
        column.width = Math.max(
          column.width || 12,
          Math.min(50, value.length + 3),
        );
      });
    });
  });
  const data = await book.xlsx.writeBuffer();
  return new Blob([data], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

async function docx(blocks: Block[]) {
  const {
    Document,
    HeadingLevel,
    Paragraph,
    TextRun,
    Table,
    TableRow,
    TableCell,
    WidthType,
    Packer,
  } = await import("docx");
  const levels = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];
  const children = blocks.map((block) => {
    if ("rows" in block) {
      return new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: block.rows.map(
          (row, i) =>
            new TableRow({
              tableHeader: i === 0,
              children: row.map(
                (text) =>
                  new TableCell({
                    shading: i ? undefined : { fill: "F1E5D9" },
                    children: [
                      new Paragraph({
                        children: [new TextRun({ text, bold: i === 0 })],
                      }),
                    ],
                  }),
              ),
            }),
        ),
      });
    }
    return new Paragraph({
      heading: block.heading ? levels[block.heading - 1] : undefined,
      spacing: { after: 160 },
      children: block.value.split("\n").map(
        (text, i) =>
          new TextRun({
            text,
            break: i ? 1 : 0,
            font: block.code ? "Consolas" : "Arial",
            size: block.heading ? 38 - block.heading * 2 : 23,
            bold: !!block.heading,
            color: "27211D",
          }),
      ),
    });
  });
  return Packer.toBlob(
    new Document({
      title: "Ответ ShawarmaAgent",
      creator: "ShawarmaAgent",
      styles: {
        default: {
          document: {
            run: { language: { value: "ru-RU" }, font: "Arial", size: 23 },
          },
        },
      },
      sections: [{ children }],
    }),
  );
}

// Print an isolated document, not the chat, even when printing without background styles.
function printAnswer(blocks: Block[], title: string) {
  const frame = document.createElement("iframe");
  frame.title = "Печать ответа";
  frame.className = "reply-print-frame";
  document.body.append(frame);
  const cleanup = () => frame.remove();
  try {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win || !win.print) throw Error();
    doc.documentElement.lang = "ru";
    doc.title = title;
    const css = doc.createElement("style");
    css.textContent = `body{font:12pt/1.45 sans-serif;overflow-wrap:anywhere;color:#201d1a} p,pre,h1,h2,h3,h4,h5,h6{white-space:pre-wrap} h1,h2,h3,h4,h5,h6{break-after:avoid} table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:10pt} th,td{border:1px solid #999;padding:4pt;text-align:left;vertical-align:top} tr{break-inside:avoid}`;
    doc.head.append(css);
    for (const block of blocks) {
      if ("rows" in block) {
        const table = doc.createElement("table");
        const head = table.createTHead(),
          body = table.createTBody();
        block.rows.forEach((row, i) => {
          const tr = (i ? body : head).insertRow();
          for (const value of row) {
            const cell = doc.createElement(i ? "td" : "th");
            cell.textContent = value;
            tr.append(cell);
          }
        });
        doc.body.append(table);
      } else {
        const el = doc.createElement(
          block.heading ? `h${block.heading}` : block.code ? "pre" : "p",
        );
        el.textContent = block.value;
        doc.body.append(el);
      }
    }
    win.addEventListener("afterprint", cleanup, { once: true });
    window.setTimeout(cleanup, 120_000);
    win.print();
  } catch {
    cleanup();
    throw Error();
  }
}

function ExportPanel({
  text,
  title,
  close,
  chatId,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { blocks, tables, cells, warning } = useMemo(
    () => parseReply(text),
    [text],
  );
  const [selected, select] = useState(0);
  const [busy, setBusy] = useState<Format | null>(null);
  const [error, setError] = useState("");
  const [file, setFile] = useState<{
    url: string;
    name: string;
    blob: Blob;
  } | null>(null);
  const [archived, mark] = useState("");
  async function archive() {
    if (!file || archived || busy) return;
    mark("Сохранение…");
    setError("");
    try {
      const data = new FormData();
      data.append("file", file.blob, file.name);
      const r = await fetch(
        "/api/spaces/chats/" + encodeURIComponent(chatId) + "/files",
        { method: "POST", body: data },
      );
      if (!r.ok) {
        const err = await r.json();
        throw Error(
          typeof err.detail === "string"
            ? err.detail
            : "Проверьте размер и формат файла.",
        );
      }
      mark("Сохранено в файлах чата");
    } catch (e) {
      mark("");
      setError(e instanceof Error ? e.message : "Ошибка сохранения");
    }
  }
  const stem = filename(title);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(
    () => () => {
      if (file) window.setTimeout(() => URL.revokeObjectURL(file.url), 30_000);
    },
    [file],
  );

  async function save(kind: Format) {
    setBusy(kind);
    setError("");
    setFile(null);
    mark("");
    try {
      if (kind === "pdf") return printAnswer(blocks, stem);
      if (
        kind === "docx" &&
        (cells > 5000 || tables.some((t) => t[0].length > 63))
      ) {
        setError(
          "Для Word таблицы слишком большие. Выберите XLSX или Markdown.",
        );
        return;
      }
      if (
        kind === "xlsx" &&
        tables.some((t) => t.some((r) => r.some((v) => v.length > 32767)))
      ) {
        setError("В ячейке больше 32 767 символов. Сохраните таблицу в CSV.");
        return;
      }
      let blob: Blob;
      switch (kind) {
        case "md":
          blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
          break;
        case "txt": {
          const plain = blocks
            .map((b) =>
              "rows" in b
                ? b.rows.map((r) => r.join("\t")).join("\n")
                : b.value,
            )
            .join("\n\n");
          blob = new Blob([plain], { type: "text/plain;charset=utf-8" });
          break;
        }
        case "docx":
          blob = await docx(blocks);
          break;
        case "xlsx":
          blob = await xlsx(tables);
          break;
        case "csv":
          blob = csv(tables[selected]);
          break;
      }
      if (!dialog.current?.open) return;
      const name =
        stem +
        (kind === "csv" ? ` — таблица ${selected + 1}` : "") +
        "." +
        kind;
      const url = URL.createObjectURL(blob);
      setFile({ name, url, blob });
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      dialog.current.append(link);
      link.click();
      window.setTimeout(() => link.remove(), 1000);
    } catch {
      setError(
        kind === "pdf"
          ? "Печать недоступна. Попробуйте другой браузер."
          : "Не удалось создать файл. Повторите попытку или выберите другой формат.",
      );
    } finally {
      setBusy(null);
    }
  }

  function option(
    kind: Format,
    Icon: typeof Download,
    title: string,
    hint: string,
    disabled = false,
  ) {
    return (
      <button
        type="button"
        disabled={!!busy || disabled}
        onClick={() => save(kind)}
      >
        <Icon aria-hidden="true" />
        <span>
          {title}
          <small>{hint}</small>
        </span>
      </button>
    );
  }
  return (
    <dialog
      ref={dialog}
      className="reply-export"
      aria-labelledby={id}
      onClose={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
    >
      <div className="reply-export-body">
        <div className="reply-export-head">
          <h2 id={id}>Экспорт ответа</h2>
          <button
            type="button"
            aria-label="Закрыть"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        <p>Только этот ответ. Файл создаётся на устройстве.</p>
        <div className="reply-export-options">
          {option("md", FileCode2, "Markdown", "Исходник .md")}
          {option("txt", FileText, "TXT", "Простой текст", !blocks.length)}
          {option("docx", FileType2, "Word", "Документ .docx", !blocks.length)}
          {option(
            "pdf",
            Printer,
            "Печать / PDF",
            "Выберите «Сохранить как PDF»",
            !blocks.length,
          )}
        </div>
        <h3>Таблицы{tables.length ? ` · ${tables.length}` : ""}</h3>
        {!tables.length ? (
          <p>
            {warning ||
              "Для CSV и XLSX нужна таблица Markdown. В этом ответе её нет."}
          </p>
        ) : (
          <>
            {tables.length > 1 && (
              <label>
                Таблица для CSV
                <select
                  value={selected}
                  disabled={!!busy}
                  onChange={(e) => select(Number(e.target.value))}
                >
                  {tables.map((t, i) => (
                    <option key={i} value={i}>
                      {i + 1}. {t[0].join(" · ").slice(0, 60)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="reply-export-options">
              {option("csv", Table2, "CSV", `Таблица ${selected + 1} · UTF-8`)}
              {option(
                "xlsx",
                Sheet,
                "Excel · XLSX",
                tables.length === 1 ? "Один лист" : "Все таблицы по листам",
              )}
            </div>
          </>
        )}
        <div role="status">
          {busy
            ? `Готовим ${busy.toUpperCase()}…`
            : file && (
                <>
                  Файл готов.{" "}
                  <a href={file.url} download={file.name}>
                    Скачать «{file.name}» ещё раз
                  </a>
                </>
              )}
        </div>
        {file && (
          <button
            type="button"
            disabled={!!archived || !!busy}
            onClick={() => void archive()}
          >
            {archived || "Сохранить в файлы чата"}
          </button>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
    </dialog>
  );
}

export default function ExportReply({ text, title, chatId }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="reply-export-open"
        title="Экспорт ответа"
        aria-label="Экспорт ответа"
        aria-haspopup="dialog"
        disabled={!text.trim()}
        onClick={() => setOpen(true)}
      >
        <Download aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <ExportPanel
            text={text}
            title={title}
            chatId={chatId}
            close={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

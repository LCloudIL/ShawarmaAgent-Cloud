import { useState } from "react";
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Image as ImageIcon,
  Printer,
  RotateCcw,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { Sheet } from "./ui/components";

export type ToolEventItem = {
  step: number;
  name: string;
  status: string;
  preview?: string;
  ok?: boolean | null;
  duration_ms?: number | null;
};

export type AskCardItem = {
  id: string;
  chat_id: string;
  job_id?: string | null;
  question: string;
  options: { label: string; description?: string }[];
  multi_select: boolean;
  allow_custom: boolean;
  answer: string;
  status: string;
};

export type MemoryEventItem = {
  id: string;
  chat_id: string;
  job_id?: string | null;
  title: string;
  body: string;
  reverted: boolean;
};

/** Collapsible iOS-style Thinking block rendered above assistant reply. */
export function ThinkingBlock({
  thinking,
  running,
}: {
  thinking: string;
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!thinking) return null;
  return (
    <div className="rc6-thinking" data-testid="thinking-block">
      <button
        type="button"
        className="rc6-thinking-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <Brain size={14} />
        <span>
          {running ? "Рассуждает…" : `Мысли · ${thinking.length} симв.`}
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && <div className="rc6-thinking-body">{thinking}</div>}
    </div>
  );
}

const TOOL_LABELS: Record<string, string> = {
  run_python: "Python (Linux)",
  run_shell: "Linux-команда",
  run_js: "Node.js",
  list_files: "Список файлов",
  read_file: "Чтение файла",
  write_file: "Запись файла",
  calculate: "Калькулятор",
  stats: "Статистика",
  clock: "Время",
};

function toolLabel(name: string): string {
  return TOOL_LABELS[name] || name;
}

/** Live tool execution bar + fullscreen/sheet timeline (ToolLiveSheet). */
export function ToolLiveBar({ events }: { events?: ToolEventItem[] }) {
  const [open, setOpen] = useState(false);
  if (!events || !events.length) return null;
  const active = events.find((e) => e.status === "running");
  const failed = events.filter((e) => e.ok === false).length;
  return (
    <>
      <button
        type="button"
        className="rc6-tool-pill"
        onClick={() => setOpen(true)}
        data-testid="tool-live-pill"
      >
        <Wrench size={13} />
        <span>
          {active
            ? `${toolLabel(active.name)}…`
            : events.length === 1
              ? `${toolLabel(events[0].name)}${failed ? " (ош.)" : ""}`
              : `Инструменты: ${events.length} шаг.${failed ? ` (${failed} ош.)` : ""}`}
        </span>
        <ChevronRight size={13} />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Инструменты в работе">
        <div style={{ display: "grid", gap: 10 }}>
          {events.map((ev) => (
            <div key={ev.step} className="rc6-tool-step">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {ev.status === "running" ? (
                  <Clock size={16} color="var(--ios-orange)" />
                ) : ev.ok === false ? (
                  <XCircle size={16} color="var(--ios-red)" />
                ) : (
                  <CheckCircle2 size={16} color="var(--ios-green)" />
                )}
                <strong style={{ fontSize: 14 }}>
                  #{ev.step} · {toolLabel(ev.name)}
                </strong>
                {typeof ev.duration_ms === "number" && (
                  <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--ios-label-secondary)" }}>
                    {ev.duration_ms} мс
                  </span>
                )}
              </div>
              {ev.preview && (
                <pre className="rc6-tool-preview">{ev.preview}</pre>
              )}
            </div>
          ))}
        </div>
      </Sheet>
    </>
  );
}

/** Interactive UserAskCardView embedded under an assistant message. */
export function UserAskCard({
  card,
  onAnswered,
}: {
  card: AskCardItem;
  onAnswered: (answerText: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = (label: string) => {
    if (card.multi_select) {
      setSelected((prev) =>
        prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label],
      );
    } else {
      void submit(label);
    }
  };

  const submit = async (ans: string) => {
    const clean = ans.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/ask-cards/${card.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: clean }),
      });
      if (r.ok) onAnswered(clean);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rc6-ask-card" data-testid="user-ask-card">
      <div className="rc6-ask-q">
        <Sparkles size={15} color="var(--ios-accent)" />
        <strong>{card.question}</strong>
      </div>
      {card.status === "answered" ? (
        <div className="rc6-ask-done">
          <CheckCircle2 size={14} color="var(--ios-green)" />
          <span>Ответ: {card.answer}</span>
        </div>
      ) : (
        <>
          {card.options.length > 0 && (
            <div className="rc6-ask-opts">
              {card.options.map((opt) => {
                const on = selected.includes(opt.label);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    className={"rc6-ask-opt" + (on ? " active" : "")}
                    disabled={busy}
                    onClick={() => toggle(opt.label)}
                  >
                    <span>{opt.label}</span>
                    {opt.description && <small>{opt.description}</small>}
                  </button>
                );
              })}
            </div>
          )}
          {card.multi_select && selected.length > 0 && (
            <button
              type="button"
              className="ios-btn primary compact"
              disabled={busy}
              onClick={() => void submit(selected.join(", "))}
            >
              Подтвердить ({selected.length})
            </button>
          )}
          {card.allow_custom && (
            <div style={{ display: "flex", gap: 6 }}>
              <input
                className="rc6-ask-input"
                placeholder="Свой вариант ответа…"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit(custom);
                }}
              />
              <button
                type="button"
                className="ios-btn primary compact"
                disabled={busy || !custom.trim()}
                onClick={() => void submit(custom)}
              >
                Ответить
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 1-tap MemoryWriteRevoker chips rendered under messages that saved memory. */
export function MemoryRevokerBar({
  events,
  onReverted,
}: {
  events: MemoryEventItem[];
  onReverted: (id: string) => void;
}) {
  const [busy, setBusy] = useState("");
  if (!events.length) return null;
  return (
    <div className="rc6-mem-bar">
      {events.map((ev) => (
        <div key={ev.id} className="rc6-mem-chip" data-testid="memory-revoker-chip">
          <span>
            {ev.reverted ? `Отменено: ${ev.title}` : `Запомнил: ${ev.title}`}
          </span>
          {!ev.reverted && (
            <button
              type="button"
              disabled={busy === ev.id}
              onClick={async () => {
                setBusy(ev.id);
                try {
                  const r = await fetch(`/api/memory/events/${ev.id}/revert`, {
                    method: "POST",
                  });
                  if (r.ok) onReverted(ev.id);
                } finally {
                  setBusy("");
                }
              }}
            >
              <RotateCcw size={12} />
              Отменить
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Selective message share/export toolbar (Markdown, Print/PDF, PNG card). */
export function ChatShareBar({
  selectedJobs,
  chatTitle,
  onClear,
}: {
  selectedJobs: { id: string; prompt: string; result: string | null }[];
  chatTitle: string;
  onClear: () => void;
}) {
  if (!selectedJobs.length) return null;

  const buildMarkdown = () =>
    `# ${chatTitle || "ShawarmaAgentCLOUD"}\n\n` +
    selectedJobs
      .map(
        (j) =>
          `**Вы:**\n${j.prompt}\n\n**ShawarmaAgent:**\n${j.result || ""}`,
      )
      .join("\n\n---\n\n");

  const downloadMd = () => {
    const blob = new Blob([buildMarkdown()], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "shawarma-selection.md";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const printPdf = () => {
    const w = window.open("", "_blank", "width=820,height=900");
    if (!w) return;
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    w.document.write(
      `<!doctype html><html><head><meta charset="utf-8"><title>${esc(chatTitle)}</title>` +
        `<style>body{font-family:-apple-system,sans-serif;max-width:740px;margin:24px auto;padding:0 16px;color:#111}` +
        `.u{background:#007aff;color:#fff;padding:10px 14px;border-radius:16px;margin:10px 0 6px auto;max-width:80%;white-space:pre-wrap}` +
        `.a{background:#f2f2f7;padding:10px 14px;border-radius:16px;margin:6px auto 14px 0;max-width:92%;white-space:pre-wrap}</style>` +
        `</head><body><h2>${esc(chatTitle)}</h2>` +
        selectedJobs
          .map((j) => `<div class="u">${esc(j.prompt)}</div><div class="a">${esc(j.result || "")}</div>`)
          .join("") +
        `</body></html>`,
    );
    w.document.close();
    w.print();
  };

  const downloadPng = () => {
    const canvas = document.createElement("canvas");
    const width = 920;
    const lines: { text: string; role: "head" | "u" | "a" }[] = [
      { text: `ShawarmaAgentCLOUD · ${chatTitle}`, role: "head" },
    ];
    for (const j of selectedJobs) {
      for (const l of (`Вы: ${j.prompt}`).match(/.{1,68}/g) || []) {
        lines.push({ text: l, role: "u" });
      }
      for (const l of (`Агент: ${(j.result || "").slice(0, 700)}`).match(/.{1,68}/g) || []) {
        lines.push({ text: l, role: "a" });
      }
    }
    canvas.width = width;
    canvas.height = Math.min(2400, 90 + lines.length * 26);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#f2f2f7";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(24, 24, canvas.width - 48, canvas.height - 48);
    let y = 62;
    for (const ln of lines) {
      ctx.font = ln.role === "head" ? "bold 20px -apple-system, sans-serif" : "15px -apple-system, sans-serif";
      ctx.fillStyle = ln.role === "u" ? "#007aff" : "#111111";
      ctx.fillText(ln.text, 44, y);
      y += 26;
      if (y > canvas.height - 32) break;
    }
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = "shawarma-card.png";
    a.click();
  };

  return (
    <div className="rc6-share-bar" data-testid="chat-share-bar">
      <strong>Выбрано: {selectedJobs.length}</strong>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginLeft: "auto" }}>
        <button type="button" className="ios-btn tinted compact" onClick={downloadMd}>
          <FileText size={14} />
          Markdown
        </button>
        <button type="button" className="ios-btn tinted compact" onClick={printPdf}>
          <Printer size={14} />
          PDF
        </button>
        <button type="button" className="ios-btn tinted compact" onClick={downloadPng}>
          <ImageIcon size={14} />
          PNG-карточка
        </button>
        <button type="button" className="ios-btn plain compact" onClick={onClear}>
          <Download size={14} style={{ display: "none" }} />
          Готово
        </button>
      </div>
    </div>
  );
}

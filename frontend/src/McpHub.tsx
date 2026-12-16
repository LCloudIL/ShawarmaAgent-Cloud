import { useEffect, useState } from "react";
import {
  FileJson,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Row, Section, Sheet, Spinner, Toggle } from "./ui/components";

export type McpServerItem = {
  id: string;
  name: string;
  url: string;
  transport: "streamable_http" | "sse";
  headers_masked: Record<string, string>;
  header_count: number;
  enabled: boolean;
  chat_enabled?: boolean;
  tools: { name: string; description: string }[];
  tool_count: number;
  last_status: string;
  last_error: string;
};

export default function McpHubSheet({
  open,
  onClose,
  backLabel,
  chatId,
}: {
  open: boolean;
  onClose: () => void;
  backLabel?: string;
  chatId?: string | null;
}) {
  const [servers, setServers] = useState<McpServerItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<"list" | "add" | "json">("list");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [authHeader, setAuthHeader] = useState("");
  const [rawJson, setRawJson] = useState(
    '{\n  "mcpServers": {\n    "docs": {\n      "url": "https://example.com/mcp",\n      "headers": { "Authorization": "Bearer ..." }\n    }\n  }\n}',
  );
  const [busyId, setBusyId] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    setLoading(true);
    try {
      const ep = chatId ? `/api/chats/${chatId}/mcp` : "/api/mcp/servers";
      const r = await fetch(ep);
      if (r.ok) {
        const d = await r.json();
        setServers(d.servers || []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setNote("");
      setErr("");
      void load();
    }
  }, [open, chatId]);

  async function addServer() {
    setErr("");
    setNote("");
    const headers: Record<string, string> = {};
    if (authHeader.trim()) headers["Authorization"] = authHeader.trim();
    const r = await fetch("/api/mcp/servers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim(),
        url: url.trim(),
        transport: "streamable_http",
        headers,
        enabled: true,
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setErr(d.detail || "Не удалось добавить MCP-сервер.");
      return;
    }
    setName("");
    setUrl("");
    setAuthHeader("");
    setMode("list");
    setNote("MCP-сервер добавлен. Нажми «Инструменты», чтобы проверить связь.");
    await load();
  }

  async function importJson() {
    setErr("");
    setNote("");
    const r = await fetch("/api/mcp/import-json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw_json: rawJson }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setErr(d.detail || "Ошибка импорта JSON.");
      return;
    }
    setMode("list");
    setNote(`Импортировано серверов: ${d.imported}`);
    await load();
  }

  async function discover(id: string) {
    setBusyId(id);
    setErr("");
    try {
      const r = await fetch(`/api/mcp/servers/${id}/discover`, { method: "POST" });
      if (r.ok) {
        const d = await r.json();
        if (d.server?.last_status === "ok") {
          setNote(`Найдено инструментов: ${d.server.tool_count}`);
        } else {
          setErr(d.server?.last_error || "Не удалось подключиться к MCP-серверу.");
        }
        await load();
      }
    } finally {
      setBusyId("");
    }
  }

  async function toggleForChat(srv: McpServerItem, next: boolean) {
    if (!chatId) return;
    const enabledIds = servers
      .filter((s) => (s.id === srv.id ? next : s.chat_enabled ?? s.enabled))
      .map((s) => s.id);
    await fetch(`/api/chats/${chatId}/mcp`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled_ids: enabledIds }),
    });
    await load();
  }

  async function remove(id: string) {
    await fetch(`/api/mcp/servers/${id}`, { method: "DELETE" });
    await load();
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="MCP-серверы"
      backLabel={backLabel}
      fullscreen
      right={
        mode === "list" ? (
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="ios-btn plain compact" onClick={() => setMode("json")}>
              <FileJson size={16} />
              JSON
            </button>
            <button type="button" className="ios-btn plain compact" onClick={() => setMode("add")}>
              <Plus size={16} />
              Добавить
            </button>
          </div>
        ) : (
          <button type="button" className="ios-btn plain compact" onClick={() => setMode("list")}>
            Назад
          </button>
        )
      }
    >
      <div style={{ display: "grid", gap: 10 }} data-testid="mcp-hub-sheet">
        {note && <div className="vault-test-ok">{note}</div>}
        {err && <div className="vault-test-err">{err}</div>}

        {mode === "add" && (
          <Section title="Новый удалённый MCP (HTTP / SSE)">
            <div className="rc6-form-pad">
              <label className="rc6-field">
                <span>Название</span>
                <input
                  placeholder="Например, GitHub Docs MCP"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="rc6-field">
                <span>HTTPS URL эндпоинта</span>
                <input
                  placeholder="https://mcp.example.com/v1"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <label className="rc6-field">
                <span>Заголовок Authorization (опционально, шифруется AES-256-GCM)</span>
                <input
                  type="password"
                  placeholder="Bearer ..."
                  value={authHeader}
                  onChange={(e) => setAuthHeader(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="ios-btn primary"
                disabled={!name.trim() || !url.trim()}
                onClick={() => void addServer()}
              >
                Сохранить MCP-сервер
              </button>
            </div>
          </Section>
        )}

        {mode === "json" && (
          <Section
            title="Импорт из JSON (Claude Desktop / Cursor)"
            footer="Поддерживается стандартный формат { mcpServers: { name: { url, headers } } }."
          >
            <div className="rc6-form-pad">
              <textarea
                rows={9}
                style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
              />
              <button type="button" className="ios-btn primary" onClick={() => void importJson()}>
                Импортировать серверы
              </button>
            </div>
          </Section>
        )}

        {mode === "list" && (
          <>
            {loading && (
              <div style={{ display: "flex", justifyContent: "center", padding: 20 }}>
                <Spinner />
              </div>
            )}
            {!loading && !servers.length && (
              <Section title="Нет подключённых MCP-серверов">
                <Row
                  icon={<Plug />}
                  iconBg="#5856d6"
                  title="Подключи внешний MCP-сервер"
                  subtitle="Добавь URL вручную или вставь JSON из Claude Desktop / Cursor. Инструменты станут доступны через /mcp."
                  chevron
                  onClick={() => setMode("json")}
                />
              </Section>
            )}
            {servers.length > 0 && (
              <Section
                title={chatId ? "MCP для текущего чата" : "Подключённые MCP-серверы"}
                footer="Включай только нужные серверы для каждого чата — агент видит их инструменты по команде /mcp."
              >
                {servers.map((srv) => (
                  <div key={srv.id} className="rc6-mcp-item">
                    <Row
                      icon={<Plug />}
                      iconBg={srv.last_status === "ok" ? "#34c759" : srv.last_status === "error" ? "#ff3b30" : "#5856d6"}
                      title={srv.name}
                      subtitle={`${srv.url} · ${srv.tool_count} инстр.${srv.last_error ? ` · ${srv.last_error}` : ""}`}
                      trailing={
                        chatId ? (
                          <Toggle
                            checked={Boolean(srv.chat_enabled ?? srv.enabled)}
                            onChange={(v) => void toggleForChat(srv, v)}
                            label={`Включить ${srv.name}`}
                          />
                        ) : undefined
                      }
                    />
                    <div className="rc6-mcp-actions">
                      <button
                        type="button"
                        className="ios-btn tinted compact"
                        disabled={busyId === srv.id}
                        onClick={() => void discover(srv.id)}
                      >
                        <RefreshCw size={13} />
                        {busyId === srv.id ? "Проверка…" : "Инструменты"}
                      </button>
                      <button
                        type="button"
                        className="ios-btn plain compact"
                        style={{ color: "var(--ios-red)" }}
                        onClick={() => void remove(srv.id)}
                      >
                        <Trash2 size={13} />
                        Удалить
                      </button>
                    </div>
                  </div>
                ))}
              </Section>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Activity,
  Ban,
  Check,
  Globe,
  ListChecks,
  Package,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { api, message } from "./design2/data";
import { Sheet } from "./ui/components";

/**
 * Платформа RC4: терминал, длинные задачи/сервисы, разрешения, интернет и
 * пакеты, здоровье сервера. Подключение (координатор, design2/App.tsx):
 *
 *   const PlatformSheet = lazy(() => import("../PlatformSheet"));
 *   const [platformOpen, setPlatformOpen] = useState(false);
 *   <button type="button" onClick={() => setPlatformOpen(true)}>Платформа</button>
 *   <PlatformSheet open={platformOpen} chatId={chatId} onClose={() => setPlatformOpen(false)} />
 *
 * chatId может быть пустой строкой: тогда чат-скоупные настройки недоступны,
 * глобальные и задачи без чата работают как обычно.
 */

type Decision = "auto" | "approval" | "deny";
type Tool =
  | "shell"
  | "python"
  | "js"
  | "internet"
  | "mcp"
  | "browser"
  | "files"
  | "long_tasks";
type InternetMode = "off" | "packages" | "approval" | "full";
type TaskKind = "long" | "service" | "terminal";
type RestartPolicy = "never" | "on-failure" | "always";

type PlatformTask = {
  id: string;
  kind: TaskKind;
  name: string;
  status: string;
  exit_code: number | null;
  restarts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};
type Approval = {
  id: string;
  chat_id: string | null;
  tool: string;
  summary: string;
  state: string;
  created_at: string;
  expires_at: string | null;
};

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: "shell", label: "Shell", hint: "команды в песочнице" },
  { id: "python", label: "Python", hint: "выполнение кода" },
  { id: "js", label: "JavaScript", hint: "выполнение кода" },
  { id: "internet", label: "Интернет", hint: "исходящие запросы" },
  { id: "mcp", label: "MCP", hint: "внешние инструменты" },
  { id: "browser", label: "Браузер", hint: "живой браузер" },
  { id: "files", label: "Файлы", hint: "чтение и запись файлов" },
  { id: "long_tasks", label: "Длинные задачи", hint: "фон и сервисы" },
];
const toolLabel = (tool: string) =>
  TOOLS.find((t) => t.id === tool)?.label ?? tool;

const DECISIONS: { id: Decision; label: string }[] = [
  { id: "auto", label: "Автоматически" },
  { id: "approval", label: "Спрашивать" },
  { id: "deny", label: "Запрещено" },
];
const DECISION_EXTRA: Record<string, string> = {
  allow: "Разрешено",
  approved: "Одобрено",
  rejected: "Отклонено",
};
const decisionLabel = (d: string | null | undefined) =>
  DECISIONS.find((x) => x.id === d)?.label ??
  (d ? (DECISION_EXTRA[d] ?? d) : "—");

const INTERNET_MODES: { id: InternetMode; label: string; hint: string }[] = [
  {
    id: "off",
    label: "Выключен",
    hint: "Никаких исходящих соединений из песочницы.",
  },
  {
    id: "packages",
    label: "Только пакеты",
    hint: "Доступны лишь реестры pip/npm для установки пакетов.",
  },
  {
    id: "approval",
    label: "С подтверждением",
    hint: "Каждый новый хост требует вашего разрешения.",
  },
  {
    id: "full",
    label: "Полный доступ",
    hint: "Исходящие соединения разрешены, трафик пишется в журнал.",
  },
];
const internetLabel = (m: string | null | undefined) =>
  INTERNET_MODES.find((x) => x.id === m)?.label ?? m ?? "—";

const STATUS_LABELS: Record<string, string> = {
  pending: "В очереди",
  queued: "В очереди",
  running: "Работает",
  done: "Завершено",
  completed: "Завершено",
  succeeded: "Завершено",
  failed: "Ошибка",
  error: "Ошибка",
  cancelled: "Отменено",
  canceled: "Отменено",
  stopped: "Остановлено",
  timeout: "Время вышло",
};
const statusLabel = (s: string) => STATUS_LABELS[s] ?? s;
const isRunning = (s: string) =>
  s === "running" || s === "pending" || s === "queued";

const RESTART_POLICIES: { id: RestartPolicy; label: string }[] = [
  { id: "never", label: "Не перезапускать" },
  { id: "on-failure", label: "При ошибке" },
  { id: "always", label: "Всегда (сервис)" },
];

const fmtTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("ru-RU", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const fmtBytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} Б`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} КБ`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} МБ`;
  return `${(n / 1024 ** 3).toFixed(2)} ГБ`;
};

function usePoll(fn: () => void, ms: number, active: boolean) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") ref.current();
    }, ms);
    return () => clearInterval(timer);
  }, [ms, active]);
}

function LoadState({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  if (error)
    return (
      <div className="pf-error" role="alert">
        <span>{error}</span>
        <button type="button" onClick={onRetry}>
          Повторить
        </button>
      </div>
    );
  if (loading)
    return (
      <p className="pf-muted" role="status">
        Загрузка…
      </p>
    );
  return null;
}

/** Произвольный ответ backend (backup-verify / update-info / pre-update). */
function ResultView({ data }: { data: unknown }) {
  if (data === null || data === undefined)
    return <p className="pf-muted">Готово.</p>;
  if (typeof data === "object") {
    const obj = data as Record<string, unknown>;
    const lines: string[] = [];
    if (typeof obj.ok === "boolean")
      lines.push(obj.ok ? "✓ Всё в порядке" : "✗ Есть проблемы");
    for (const key of ["message", "detail", "status", "version"]) {
      if (typeof obj[key] === "string") lines.push(String(obj[key]));
    }
    const rest = Object.fromEntries(
      Object.entries(obj).filter(
        ([k]) => !["ok", "message", "detail", "status", "version"].includes(k),
      ),
    );
    return (
      <div>
        {lines.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
        {Object.keys(rest).length > 0 && (
          <pre className="pf-pre">{JSON.stringify(rest, null, 2)}</pre>
        )}
      </div>
    );
  }
  return <p>{String(data)}</p>;
}

/* ---------------- Терминал ---------------- */

function TerminalTab({ chatId, active }: { chatId: string; active: boolean }) {
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [log, setLog] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const offset = useRef(0);
  const preRef = useRef<HTMLPreElement | null>(null);
  const stickBottom = useRef(true);
  const colsRef = useRef(80);
  const lookedUp = useRef(false);

  const measureCols = useCallback(() => {
    const width = preRef.current?.clientWidth ?? 360;
    // ~7.8px на символ при шрифте 13px monospace.
    return Math.max(40, Math.min(220, Math.floor((width - 24) / 7.8)));
  }, []);

  const fetchLog = useCallback(async (id: string, fromStart = false) => {
    const from = fromStart ? 0 : offset.current;
    const data = await api<{ text: string; offset: number }>(
      `platform/tasks/${encodeURIComponent(id)}/log?offset=${from}`,
    );
    offset.current = data.offset;
    if (fromStart) setLog(data.text);
    else if (data.text) setLog((prev) => prev + data.text);
  }, []);

  // При первом открытии подхватываем уже работающую сессию этого чата.
  useEffect(() => {
    if (!active || lookedUp.current) return;
    lookedUp.current = true;
    (async () => {
      try {
        const data = await api<{ items: PlatformTask[] }>(
          "platform/tasks" +
            (chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
        );
        const running = (data.items ?? []).find(
          (t) => t.kind === "terminal" && isRunning(t.status),
        );
        if (running) {
          setTaskId(running.id);
          setStatus(running.status);
          await fetchLog(running.id, true);
        }
      } catch {
        /* Нет сессии или backend ещё не готов — покажем кнопку создания. */
      }
    })();
  }, [active, chatId, fetchLog]);

  usePoll(
    () => {
      if (!taskId) return;
      void fetchLog(taskId).catch(() => {});
      void api<{ items: PlatformTask[] }>(
        "platform/tasks" +
          (chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
      )
        .then((d) => {
          const task = (d.items ?? []).find((t) => t.id === taskId);
          if (task) setStatus(task.status);
        })
        .catch(() => {});
    },
    1500,
    active && !!taskId && (!status || isRunning(status)),
  );

  useEffect(() => {
    const pre = preRef.current;
    if (pre && stickBottom.current) pre.scrollTop = pre.scrollHeight;
  }, [log]);

  // Resize по ширине контейнера (поворот экрана, изменение окна).
  useEffect(() => {
    if (!taskId || !preRef.current || typeof ResizeObserver === "undefined")
      return;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const cols = measureCols();
        if (Math.abs(cols - colsRef.current) >= 2) {
          colsRef.current = cols;
          void api(
            `platform/tasks/${encodeURIComponent(taskId)}/resize`,
            "POST",
            { cols, rows: 24 },
          ).catch(() => {});
        }
      }, 400);
    });
    observer.observe(preRef.current);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [taskId, measureCols]);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const cols = measureCols();
      colsRef.current = cols;
      const data = await api<any>("platform/tasks", "POST", {
        chat_id: chatId || null,
        kind: "terminal",
        name: "Терминал",
        command: "sh",
        restart_policy: "never",
        cols,
        rows: 24,
      });
      const id = data?.id ?? data?.task?.id ?? data?.item?.id;
      if (!id) throw Error("Сервер не вернул идентификатор сессии");
      offset.current = 0;
      setLog("");
      setStatus("running");
      setTaskId(String(id));
      await fetchLog(String(id), true).catch(() => {});
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function send(data: string) {
    if (!taskId) return;
    try {
      await api(`platform/tasks/${encodeURIComponent(taskId)}/input`, "POST", {
        data,
      });
      void fetchLog(taskId).catch(() => {});
    } catch (e) {
      setError(message(e));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const line = input;
    setInput("");
    void send(line + "\n");
  }

  async function reconnect() {
    if (!taskId) return;
    setError("");
    try {
      offset.current = 0;
      await fetchLog(taskId, true);
    } catch (e) {
      setError(message(e));
    }
  }

  async function stop() {
    if (!taskId) return;
    setBusy(true);
    try {
      await api(
        `platform/tasks/${encodeURIComponent(taskId)}/stop`,
        "POST",
        {},
      );
      setStatus("stopped");
      await fetchLog(taskId).catch(() => {});
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const running = !!taskId && (!status || isRunning(status));
  return (
    <div className="pf-stack">
      {error && (
        <div className="pf-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")}>
            Скрыть
          </button>
        </div>
      )}
      {!taskId ? (
        <div className="pf-card pf-stack">
          <p>
            Интерактивная shell-сессия в песочнице
            {chatId ? " этого чата" : ""}. Вывод обновляется каждые полторы
            секунды.
          </p>
          <button
            type="button"
            className="primary pf-touch"
            disabled={busy}
            onClick={() => void create()}
          >
            <Terminal size={18} /> {busy ? "Запуск…" : "Создать сессию"}
          </button>
        </div>
      ) : (
        <>
          <div className="pf-row">
            <span className="pf-muted">
              Сессия · {status ? statusLabel(status) : "работает"}
            </span>
            <span className="pf-spacer" />
            <button
              type="button"
              className="pf-touch"
              onClick={() => void reconnect()}
            >
              <RefreshCw size={16} /> Перечитать
            </button>
            {running ? (
              <button
                type="button"
                className="pf-touch"
                disabled={busy}
                onClick={() => void stop()}
              >
                <Square size={16} /> Стоп
              </button>
            ) : (
              <button
                type="button"
                className="pf-touch"
                disabled={busy}
                onClick={() => {
                  setTaskId(null);
                  setStatus("");
                  setLog("");
                  offset.current = 0;
                }}
              >
                <Plus size={16} /> Новая сессия
              </button>
            )}
          </div>
          <pre
            ref={preRef}
            className="pf-term"
            aria-label="Вывод терминала"
            onScroll={(e) => {
              const el = e.currentTarget;
              stickBottom.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}
          >
            {log || "…"}
          </pre>
          <form className="pf-row" onSubmit={submit}>
            <input
              className="pf-input pf-mono"
              value={input}
              disabled={!running}
              placeholder={running ? "Команда и Enter" : "Сессия завершена"}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Ввод в терминал"
              onChange={(e) => setInput(e.target.value)}
            />
            <button
              type="submit"
              className="primary pf-touch"
              disabled={!running}
            >
              Enter
            </button>
            <button
              type="button"
              className="pf-touch"
              disabled={!running}
              aria-label="Ctrl+C — прервать"
              onClick={() => void send("\u0003")}
            >
              Ctrl+C
            </button>
          </form>
        </>
      )}
    </div>
  );
}

/* ---------------- Задачи ---------------- */

function TaskLog({ task, active }: { task: PlatformTask; active: boolean }) {
  const [log, setLog] = useState("");
  const [error, setError] = useState("");
  const offset = useRef(0);
  const load = useCallback(
    async (fromStart = false) => {
      try {
        const from = fromStart ? 0 : offset.current;
        const data = await api<{ text: string; offset: number }>(
          `platform/tasks/${encodeURIComponent(task.id)}/log?offset=${from}`,
        );
        offset.current = data.offset;
        if (fromStart) setLog(data.text);
        else if (data.text) setLog((prev) => prev + data.text);
        setError("");
      } catch (e) {
        setError(message(e));
      }
    },
    [task.id],
  );
  useEffect(() => {
    offset.current = 0;
    void load(true);
  }, [load]);
  usePoll(() => void load(), 1500, active && isRunning(task.status));
  if (error) return <p role="alert">{error}</p>;
  return (
    <pre className="pf-term pf-term-small">{log || "Вывода пока нет."}</pre>
  );
}

function TasksTab({ chatId, active }: { chatId: string; active: boolean }) {
  const [items, setItems] = useState<PlatformTask[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [kind, setKind] = useState<"long" | "service">("long");
  const [restart, setRestart] = useState<RestartPolicy>("never");

  const load = useCallback(async () => {
    try {
      const data = await api<{ items: PlatformTask[] }>(
        "platform/tasks" +
          (chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
      );
      setItems(
        (data.items ?? []).filter(
          (t) => t.kind === "long" || t.kind === "service",
        ),
      );
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [chatId]);

  useEffect(() => {
    if (active && items === null) void load();
  }, [active, items, load]);
  usePoll(() => void load(), 5000, active);

  async function act(path: string, body?: object) {
    setBusy(true);
    setError("");
    try {
      await api(path, "POST", body ?? {});
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    await act("platform/tasks", {
      chat_id: chatId || null,
      kind,
      name: name.trim() || (kind === "service" ? "Сервис" : "Задача"),
      command: command.trim(),
      restart_policy: restart,
      cols: 80,
      rows: 24,
    });
    setName("");
    setCommand("");
  }

  return (
    <div className="pf-stack">
      <form className="pf-card pf-stack" onSubmit={create}>
        <h3>Новая задача</h3>
        <label>
          Название
          <input
            className="pf-input"
            value={name}
            maxLength={80}
            placeholder="Ночная сборка"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Команда
          <input
            className="pf-input pf-mono"
            value={command}
            required
            placeholder="python3 job.py"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setCommand(e.target.value)}
          />
        </label>
        <div className="pf-row">
          <label className="pf-grow">
            Тип
            <select
              className="pf-input"
              value={kind}
              onChange={(e) => setKind(e.target.value as "long" | "service")}
            >
              <option value="long">Длинная задача</option>
              <option value="service">Сервис</option>
            </select>
          </label>
          <label className="pf-grow">
            Перезапуск
            <select
              className="pf-input"
              value={restart}
              onChange={(e) => setRestart(e.target.value as RestartPolicy)}
            >
              {RESTART_POLICIES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="submit"
          className="primary pf-touch"
          disabled={busy || !command.trim()}
        >
          <Play size={18} /> Запустить
        </button>
      </form>

      <LoadState
        loading={items === null}
        error={error}
        onRetry={() => void load()}
      />
      {items !== null && items.length === 0 && (
        <p className="pf-muted">
          Длинных задач и сервисов{chatId ? " в этом чате" : ""} пока нет.
        </p>
      )}
      {(items ?? []).map((task) => (
        <div className="pf-card pf-stack" key={task.id}>
          <div className="pf-row">
            <strong className="pf-grow">{task.name}</strong>
            <span className="pf-badge">
              {task.kind === "service" ? "Сервис" : "Задача"}
            </span>
            <span className="pf-badge">{statusLabel(task.status)}</span>
          </div>
          <p className="pf-muted">
            Создана {fmtTime(task.created_at)}
            {task.started_at && ` · старт ${fmtTime(task.started_at)}`}
            {task.finished_at && ` · конец ${fmtTime(task.finished_at)}`}
            {task.exit_code !== null && ` · код выхода ${task.exit_code}`}
            {task.restarts > 0 && ` · перезапусков ${task.restarts}`}
          </p>
          <div className="pf-row pf-wrap">
            <button
              type="button"
              className="pf-touch"
              aria-expanded={openLog === task.id}
              onClick={() => setOpenLog(openLog === task.id ? null : task.id)}
            >
              {openLog === task.id ? "Скрыть лог" : "Лог"}
            </button>
            {isRunning(task.status) ? (
              <>
                <button
                  type="button"
                  className="pf-touch"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      `platform/tasks/${encodeURIComponent(task.id)}/cancel`,
                    )
                  }
                >
                  <X size={16} /> Отмена
                </button>
                <button
                  type="button"
                  className="pf-touch"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      `platform/tasks/${encodeURIComponent(task.id)}/stop`,
                    )
                  }
                >
                  <Square size={16} /> Стоп
                </button>
              </>
            ) : (
              <button
                type="button"
                className="pf-touch"
                disabled={busy}
                onClick={() =>
                  void act(
                    `platform/tasks/${encodeURIComponent(task.id)}/retry`,
                  )
                }
              >
                <RotateCcw size={16} /> Повтор
              </button>
            )}
          </div>
          {openLog === task.id && <TaskLog task={task} active={active} />}
        </div>
      ))}
    </div>
  );
}

/* ---------------- Разрешения ---------------- */

type PermissionsData = {
  global: Partial<Record<Tool, Decision>>;
  chat: Partial<Record<Tool, Decision>>;
  effective: Partial<Record<Tool, Decision>>;
};
type JournalItem = {
  chat_id: string | null;
  tool: string;
  decision: string;
  reason: string | null;
  created_at: string;
};
const SCOPES = [
  { id: "once", label: "Только сейчас" },
  { id: "session", label: "На сессию" },
  { id: "chat", label: "Для этого чата" },
  { id: "always", label: "Всегда" },
] as const;

function PermissionsTab({
  chatId,
  active,
}: {
  chatId: string;
  active: boolean;
}) {
  const [perms, setPerms] = useState<PermissionsData | null>(null);
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [journal, setJournal] = useState<JournalItem[] | null>(null);
  const [scopes, setScopes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, a, j] = await Promise.all([
        api<PermissionsData>(
          "platform/permissions" +
            (chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
        ),
        api<{ items: Approval[] }>("platform/approvals?state=pending"),
        api<{ items: JournalItem[] }>("platform/journal?limit=50"),
      ]);
      setPerms(p);
      setApprovals(a.items ?? []);
      setJournal(j.items ?? []);
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [chatId]);

  useEffect(() => {
    if (active && perms === null) void load();
  }, [active, perms, load]);
  usePoll(() => void load(), 5000, active && !busy);

  async function setDecision(
    scope: "global" | "chat",
    tool: Tool,
    value: string,
  ) {
    setBusy(true);
    setError("");
    try {
      await api("platform/permissions", "PUT", {
        chat_id: scope === "chat" ? chatId : null,
        tool,
        decision: value || null,
      });
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function decide(approval: Approval, decision: "approved" | "rejected") {
    setBusy(true);
    setError("");
    try {
      await api(
        `platform/approvals/${encodeURIComponent(approval.id)}/decide`,
        "POST",
        { decision, scope: scopes[approval.id] ?? "once" },
      );
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const decisionSelect = (
    scope: "global" | "chat",
    tool: Tool,
    value: Decision | undefined,
    inheritLabel: string,
  ) => (
    <select
      className="pf-input pf-select-small"
      aria-label={`${toolLabel(tool)} — ${scope === "global" ? "глобально" : "этот чат"}`}
      disabled={busy || (scope === "chat" && !chatId)}
      value={value ?? ""}
      onChange={(e) => void setDecision(scope, tool, e.target.value)}
    >
      <option value="">{inheritLabel}</option>
      {DECISIONS.map((d) => (
        <option key={d.id} value={d.id}>
          {d.label}
        </option>
      ))}
    </select>
  );

  return (
    <div className="pf-stack">
      <LoadState
        loading={perms === null}
        error={error}
        onRetry={() => void load()}
      />

      <section className="pf-card pf-stack">
        <h3>Ожидают подтверждения</h3>
        {approvals !== null && approvals.length === 0 && (
          <p className="pf-muted">Запросов нет — всё спокойно.</p>
        )}
        {(approvals ?? []).map((approval) => (
          <div className="pf-subcard pf-stack" key={approval.id}>
            <div className="pf-row">
              <strong className="pf-grow">{toolLabel(approval.tool)}</strong>
              <span className="pf-muted">{fmtTime(approval.created_at)}</span>
            </div>
            <p>{approval.summary}</p>
            {approval.expires_at && (
              <p className="pf-muted">
                Истекает {fmtTime(approval.expires_at)}
              </p>
            )}
            <label>
              Применить
              <select
                className="pf-input"
                value={scopes[approval.id] ?? "once"}
                disabled={busy}
                onChange={(e) =>
                  setScopes({ ...scopes, [approval.id]: e.target.value })
                }
              >
                {SCOPES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="pf-row">
              <button
                type="button"
                className="primary pf-touch pf-grow"
                disabled={busy}
                onClick={() => void decide(approval, "approved")}
              >
                <Check size={18} /> Разрешить
              </button>
              <button
                type="button"
                className="pf-touch pf-grow"
                disabled={busy}
                onClick={() => void decide(approval, "rejected")}
              >
                <Ban size={18} /> Запретить
              </button>
            </div>
          </div>
        ))}
      </section>

      {perms && (
        <section className="pf-card pf-stack">
          <h3>Матрица разрешений</h3>
          {!chatId && (
            <p className="pf-muted">
              Откройте сохранённый чат, чтобы задавать правила для него;
              глобальные правила доступны всегда.
            </p>
          )}
          <div className="pf-matrix-head" aria-hidden="true">
            <span>Инструмент</span>
            <span>Глобально</span>
            <span>Этот чат</span>
            <span>Итог</span>
          </div>
          {TOOLS.map((tool) => (
            <div className="pf-matrix-row" key={tool.id}>
              <span>
                {tool.label}
                <small className="pf-muted pf-block">{tool.hint}</small>
              </span>
              {decisionSelect(
                "global",
                tool.id,
                perms.global?.[tool.id],
                "По умолчанию",
              )}
              {decisionSelect(
                "chat",
                tool.id,
                perms.chat?.[tool.id],
                "Наследовать",
              )}
              <span className="pf-badge">
                {decisionLabel(perms.effective?.[tool.id])}
              </span>
            </div>
          ))}
        </section>
      )}

      <section className="pf-card pf-stack">
        <h3>Журнал решений</h3>
        {journal !== null && journal.length === 0 && (
          <p className="pf-muted">Решений пока не принималось.</p>
        )}
        {(journal ?? []).map((item, i) => (
          <div className="pf-row pf-journal" key={i}>
            <span className="pf-muted">{fmtTime(item.created_at)}</span>
            <span className="pf-grow">
              {toolLabel(item.tool)}
              {item.reason && (
                <small className="pf-muted pf-block">{item.reason}</small>
              )}
            </span>
            <span className="pf-badge">{decisionLabel(item.decision)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}

/* ---------------- Интернет и пакеты ---------------- */

type InternetData = {
  global: InternetMode | null;
  chat: InternetMode | null;
  effective: InternetMode | null;
};
type PackagesData = {
  pip: unknown[];
  npm: unknown[];
  used_bytes?: number;
  home_bytes?: number;
  quota_bytes: number;
};
type EgressItem = {
  ts: string;
  chat_id: string | null;
  host: string;
  mode: string;
  decision: string;
  bytes_in: number;
  bytes_out: number;
};

const packageLabel = (entry: unknown): string => {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const obj = entry as Record<string, unknown>;
    const name = obj.name ?? obj.package ?? "";
    const version = obj.version ?? "";
    return [name, version].filter(Boolean).join(" ") || JSON.stringify(obj);
  }
  return String(entry);
};

function InternetTab({ chatId, active }: { chatId: string; active: boolean }) {
  const [internet, setInternet] = useState<InternetData | null>(null);
  const [packages, setPackages] = useState<PackagesData | null>(null);
  const [egress, setEgress] = useState<EgressItem[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ecosystem, setEcosystem] = useState<"pip" | "npm">("pip");
  const [toInstall, setToInstall] = useState("");

  const load = useCallback(async () => {
    try {
      const [net, pkgs, log] = await Promise.all([
        api<InternetData>(
          "platform/internet" +
            (chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
        ),
        api<PackagesData>("platform/packages"),
        api<{ items: EgressItem[] }>("platform/egress-log?limit=50"),
      ]);
      setInternet(net);
      setPackages(pkgs);
      setEgress(log.items ?? []);
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [chatId]);

  useEffect(() => {
    if (active && internet === null) void load();
  }, [active, internet, load]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const modeSelect = (
    scope: "global" | "chat",
    value: InternetMode | null | undefined,
    inheritLabel: string,
  ) => (
    <select
      className="pf-input"
      aria-label={scope === "global" ? "Режим глобально" : "Режим для чата"}
      disabled={busy || (scope === "chat" && !chatId)}
      value={value ?? ""}
      onChange={(e) =>
        void act(() =>
          api("platform/internet", "PUT", {
            chat_id: scope === "chat" ? chatId : null,
            mode: e.target.value || null,
          }),
        )
      }
    >
      <option value="">{inheritLabel}</option>
      {INTERNET_MODES.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  );

  const usedBytes = packages?.used_bytes ?? packages?.home_bytes ?? 0;
  const quotaPercent =
    packages && packages.quota_bytes > 0
      ? Math.min(100, (usedBytes * 100) / packages.quota_bytes)
      : 0;

  return (
    <div className="pf-stack">
      <LoadState
        loading={internet === null}
        error={error}
        onRetry={() => void load()}
      />

      {internet && (
        <section className="pf-card pf-stack">
          <h3>Режим интернета</h3>
          <label>
            Глобально
            {modeSelect("global", internet.global, "По умолчанию")}
          </label>
          <label>
            Этот чат
            {modeSelect("chat", internet.chat, "Наследовать глобальный")}
          </label>
          {!chatId && (
            <p className="pf-muted">
              Откройте сохранённый чат, чтобы задать режим только для него.
            </p>
          )}
          <p>
            Сейчас действует:{" "}
            <strong>{internetLabel(internet.effective)}</strong>
          </p>
          <ul className="pf-hints">
            {INTERNET_MODES.map((m) => (
              <li key={m.id}>
                <strong>{m.label}.</strong> {m.hint}
              </li>
            ))}
          </ul>
        </section>
      )}

      {packages && (
        <section className="pf-card pf-stack">
          <h3>
            <Package size={18} /> Пакеты песочницы
          </h3>
          <p className="pf-muted">
            Занято {fmtBytes(usedBytes)} из {fmtBytes(packages.quota_bytes)}
          </p>
          <div
            className="pf-quota"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(quotaPercent)}
            aria-label="Заполненность квоты пакетов"
          >
            <span style={{ width: `${quotaPercent}%` }} />
          </div>
          <div>
            <strong>pip</strong>
            {packages.pip?.length ? (
              <ul className="pf-packages">
                {packages.pip.map((p, i) => (
                  <li key={i}>{packageLabel(p)}</li>
                ))}
              </ul>
            ) : (
              <p className="pf-muted">Ничего не установлено.</p>
            )}
          </div>
          <div>
            <strong>npm</strong>
            {packages.npm?.length ? (
              <ul className="pf-packages">
                {packages.npm.map((p, i) => (
                  <li key={i}>{packageLabel(p)}</li>
                ))}
              </ul>
            ) : (
              <p className="pf-muted">Ничего не установлено.</p>
            )}
          </div>
          <form
            className="pf-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const list = toInstall.split(/[\s,]+/).filter(Boolean);
              if (!list.length) return;
              void act(async () => {
                await api("platform/packages/install", "POST", {
                  chat_id: chatId || null,
                  ecosystem,
                  packages: list,
                });
                setToInstall("");
              });
            }}
          >
            <div className="pf-row">
              <label>
                Реестр
                <select
                  className="pf-input"
                  value={ecosystem}
                  disabled={busy}
                  onChange={(e) =>
                    setEcosystem(e.target.value as "pip" | "npm")
                  }
                >
                  <option value="pip">pip</option>
                  <option value="npm">npm</option>
                </select>
              </label>
              <label className="pf-grow">
                Пакеты через пробел
                <input
                  className="pf-input pf-mono"
                  value={toInstall}
                  placeholder={
                    ecosystem === "pip" ? "requests pandas" : "lodash"
                  }
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => setToInstall(e.target.value)}
                />
              </label>
            </div>
            <button
              type="submit"
              className="primary pf-touch"
              disabled={busy || !toInstall.trim()}
            >
              {busy ? "Установка…" : "Установить"}
            </button>
          </form>
          <button
            type="button"
            className="pf-touch"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Сбросить все установленные пакеты песочницы? Их можно будет установить заново.",
                )
              )
                void act(() => api("platform/packages/reset", "POST", {}));
            }}
          >
            <Trash2 size={16} /> Сбросить пакеты
          </button>
        </section>
      )}

      <section className="pf-card pf-stack">
        <div className="pf-row">
          <h3 className="pf-grow">Журнал исходящего трафика</h3>
          <button
            type="button"
            className="pf-touch"
            disabled={busy}
            aria-label="Обновить журнал"
            onClick={() => void load()}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        {egress !== null && egress.length === 0 && (
          <p className="pf-muted">Исходящих соединений ещё не было.</p>
        )}
        {(egress ?? []).map((item, i) => (
          <div className="pf-row pf-journal" key={i}>
            <span className="pf-muted">{fmtTime(item.ts)}</span>
            <span className="pf-grow pf-mono">
              {item.host}
              <small className="pf-muted pf-block">
                {internetLabel(item.mode)} · ↓ {fmtBytes(item.bytes_in)} · ↑{" "}
                {fmtBytes(item.bytes_out)}
              </small>
            </span>
            <span className="pf-badge">{decisionLabel(item.decision)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}

/* ---------------- Здоровье ---------------- */

type HealthData = {
  ok: boolean;
  version?: string;
  components: Record<string, { ok: boolean; detail?: string | null }>;
};
const COMPONENT_LABELS: Record<string, string> = {
  db: "База данных",
  redis: "Redis",
  disk: "Диск",
  runner: "Исполнитель задач",
  runner_spool: "Очередь исполнителя",
  sandbox: "Песочница",
  egress: "Исходящий трафик",
  egress_policy: "Политика исходящего трафика",
};

function HealthTab({ active }: { active: boolean }) {
  const [health, setHealth] = useState<HealthData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [backupResult, setBackupResult] = useState<unknown>(undefined);
  const [updateInfo, setUpdateInfo] = useState<unknown>(undefined);
  const [preUpdateResult, setPreUpdateResult] = useState<unknown>(undefined);

  const load = useCallback(async () => {
    try {
      setHealth(await api<HealthData>("platform/health"));
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, []);

  useEffect(() => {
    if (active && health === null) void load();
  }, [active, health, load]);
  usePoll(() => void load(), 15000, active);

  async function run(
    key: string,
    fn: () => Promise<unknown>,
    save: (data: unknown) => void,
  ) {
    setBusy(key);
    setError("");
    try {
      save(await fn());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="pf-stack">
      <LoadState
        loading={health === null}
        error={error}
        onRetry={() => void load()}
      />
      {health && (
        <section className="pf-card pf-stack">
          <div className="pf-row">
            <h3 className="pf-grow">
              {health.ok ? "✓ Сервер здоров" : "✗ Есть проблемы"}
            </h3>
            {health.version && (
              <span className="pf-badge">версия {health.version}</span>
            )}
            <button
              type="button"
              className="pf-touch"
              aria-label="Обновить состояние"
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {Object.entries(health.components ?? {}).map(([name, comp]) => (
            <div className="pf-row pf-journal" key={name}>
              <span aria-hidden="true">{comp.ok ? "✓" : "✗"}</span>
              <span className="pf-grow">
                {COMPONENT_LABELS[name] ?? name}
                {comp.detail && (
                  <small className="pf-muted pf-block">{comp.detail}</small>
                )}
              </span>
              <span className="pf-badge">
                {comp.ok ? "Работает" : "Проблема"}
              </span>
            </div>
          ))}
        </section>
      )}

      <section className="pf-card pf-stack">
        <h3>Резервная копия</h3>
        <p className="pf-muted">
          Проверка целостности последней резервной копии без восстановления.
        </p>
        <button
          type="button"
          className="pf-touch"
          disabled={!!busy}
          onClick={() =>
            void run(
              "backup",
              () => api("platform/backup-verify", "POST", {}),
              setBackupResult,
            )
          }
        >
          {busy === "backup" ? "Проверяем…" : "Проверить копию"}
        </button>
        {backupResult !== undefined && <ResultView data={backupResult} />}
      </section>

      <section className="pf-card pf-stack">
        <h3>Обновление</h3>
        <button
          type="button"
          className="pf-touch"
          disabled={!!busy}
          onClick={() =>
            void run(
              "update-info",
              () => api("platform/update-info"),
              setUpdateInfo,
            )
          }
        >
          {busy === "update-info" ? "Проверяем…" : "Проверить обновления"}
        </button>
        {updateInfo !== undefined && <ResultView data={updateInfo} />}
        <button
          type="button"
          className="pf-touch"
          disabled={!!busy}
          onClick={() => {
            if (
              window.confirm(
                "Подготовить сервер к обновлению (резервная копия и проверки)? Само обновление не запускается.",
              )
            )
              void run(
                "pre-update",
                () => api("platform/pre-update", "POST", {}),
                setPreUpdateResult,
              );
          }}
        >
          {busy === "pre-update" ? "Готовим…" : "Подготовить к обновлению"}
        </button>
        {preUpdateResult !== undefined && <ResultView data={preUpdateResult} />}
      </section>
    </div>
  );
}

/* ---------------- Лист целиком ---------------- */

const TABS = [
  { id: "terminal", label: "Терминал", icon: Terminal },
  { id: "tasks", label: "Задачи", icon: ListChecks },
  { id: "permissions", label: "Разрешения", icon: ShieldCheck },
  { id: "internet", label: "Интернет", icon: Globe },
  { id: "health", label: "Здоровье", icon: Activity },
] as const;
type TabId = (typeof TABS)[number]["id"];

const PF_CSS = `
.pf-root{display:grid;gap:12px;padding:12px max(12px,env(safe-area-inset-right)) calc(20px + env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));min-width:0}
.pf-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--edge,#51453c);padding-bottom:8px}
.pf-tabs button{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:9px 8px;font-size:14px}
.pf-tabs [aria-pressed="true"]{background:#ff964f14;color:var(--accent,#ff964f)}
.pf-stack{display:grid;gap:12px;min-width:0}
.pf-card{border-radius:12px;background:var(--card,#201d1a);border:1px solid var(--edge,#51453c);padding:12px;min-width:0}
.pf-subcard{border-radius:10px;border:1px solid var(--edge,#51453c);padding:10px;min-width:0}
.pf-card h3{margin:0;font-size:16px;display:flex;align-items:center;gap:8px}
.pf-row{display:flex;gap:8px;align-items:center;min-width:0}
.pf-wrap{flex-wrap:wrap}
.pf-grow{flex:1;min-width:0}
.pf-spacer{flex:1}
.pf-muted{color:var(--muted,#c9b8ab);font-size:13px;line-height:1.5}
.pf-block{display:block}
.pf-touch{min-height:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 14px}
.pf-input{width:100%;min-height:44px;margin-top:6px;padding:10px;border-radius:10px;border:1px solid var(--edge,#51453c);background:var(--card,#201d1a);color:inherit;font:inherit;min-width:0}
.pf-select-small{margin-top:0;min-height:44px;padding:6px}
.pf-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.pf-badge{flex:none;font-size:12px;padding:4px 8px;border-radius:999px;border:1px solid var(--edge,#51453c);color:var(--muted,#c9b8ab)}
.pf-error{display:flex;gap:8px;align-items:center;justify-content:space-between;border:1px solid var(--danger,#c63945);border-radius:12px;padding:10px 12px}
.pf-error button{min-height:44px;flex:none}
.pf-term{background:#141110;color:#e8ded4;border:1px solid var(--edge,#51453c);border-radius:12px;padding:12px;margin:0;min-height:240px;max-height:52dvh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.5}
.pf-term-small{min-height:120px;max-height:36dvh}
.pf-pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;background:#141110;border-radius:10px;padding:10px;overflow:auto;max-height:40dvh}
.pf-matrix-head,.pf-matrix-row{display:grid;grid-template-columns:minmax(84px,1.1fr) 1fr 1fr auto;gap:8px;align-items:center;min-width:0}
.pf-matrix-head{font-size:12px;color:var(--muted,#c9b8ab)}
.pf-matrix-row{padding:6px 0;border-top:1px solid var(--edge,#51453c);font-size:14px}
.pf-journal{padding:6px 0;border-top:1px solid var(--edge,#51453c);font-size:14px}
.pf-hints{margin:0;padding-left:18px;display:grid;gap:4px;font-size:13px;color:var(--muted,#c9b8ab);line-height:1.5}
.pf-packages{margin:6px 0 0;padding-left:18px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;display:grid;gap:2px}
.pf-quota{height:8px;border-radius:999px;background:#141110;overflow:hidden}
.pf-quota span{display:block;height:100%;background:var(--accent,#ff964f)}
.pf-root label{font-size:14px;min-width:0}
`;

export default function PlatformSheet({
  open,
  chatId,
  onClose,
}: {
  open: boolean;
  chatId: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<TabId>("terminal");
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Платформа"
      backLabel="Чат"
      fullscreen
    >
      <style>{PF_CSS}</style>
      <div className="pf-root">
        <div className="pf-tabs" role="group" aria-label="Разделы платформы">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              <Icon size={17} /> {label}
            </button>
          ))}
        </div>
        {/* Вкладки не размонтируются: сессия терминала и логи переживают
            переключения, поллинг работает только у активной вкладки. */}
        <div hidden={tab !== "terminal"}>
          <TerminalTab chatId={chatId} active={open && tab === "terminal"} />
        </div>
        <div hidden={tab !== "tasks"}>
          <TasksTab chatId={chatId} active={open && tab === "tasks"} />
        </div>
        <div hidden={tab !== "permissions"}>
          <PermissionsTab
            chatId={chatId}
            active={open && tab === "permissions"}
          />
        </div>
        <div hidden={tab !== "internet"}>
          <InternetTab chatId={chatId} active={open && tab === "internet"} />
        </div>
        <div hidden={tab !== "health"}>
          <HealthTab active={open && tab === "health"} />
        </div>
      </div>
    </Sheet>
  );
}

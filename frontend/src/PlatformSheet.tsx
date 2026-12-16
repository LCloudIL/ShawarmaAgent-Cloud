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
 * RC4 platform: terminal, long tasks/services, permissions, internet and
 * packages, server health. Wiring (coordinator, design2/App.tsx):
 *
 *   const PlatformSheet = lazy(() => import("../PlatformSheet"));
 *   const [platformOpen, setPlatformOpen] = useState(false);
 *   <button type="button" onClick={() => setPlatformOpen(true)}>Platform</button>
 *   <PlatformSheet open={platformOpen} chatId={chatId} onClose={() => setPlatformOpen(false)} />
 *
 * chatId may be an empty string: then chat-scoped settings are unavailable,
 * global ones and tasks without a chat work as usual.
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
  { id: "shell", label: "Shell", hint: "commands in the sandbox" },
  { id: "python", label: "Python", hint: "code execution" },
  { id: "js", label: "JavaScript", hint: "code execution" },
  { id: "internet", label: "Internet", hint: "outgoing requests" },
  { id: "mcp", label: "MCP", hint: "external tools" },
  { id: "browser", label: "Browser", hint: "live browser" },
  { id: "files", label: "Files", hint: "reading and writing files" },
  { id: "long_tasks", label: "Long tasks", hint: "background and services" },
];
const toolLabel = (tool: string) =>
  TOOLS.find((t) => t.id === tool)?.label ?? tool;

const DECISIONS: { id: Decision; label: string }[] = [
  { id: "auto", label: "Automatically" },
  { id: "approval", label: "Ask" },
  { id: "deny", label: "Denied" },
];
const DECISION_EXTRA: Record<string, string> = {
  allow: "Allowed",
  approved: "Approved",
  rejected: "Rejected",
};
const decisionLabel = (d: string | null | undefined) =>
  DECISIONS.find((x) => x.id === d)?.label ??
  (d ? (DECISION_EXTRA[d] ?? d) : "—");

const INTERNET_MODES: { id: InternetMode; label: string; hint: string }[] = [
  {
    id: "off",
    label: "Off",
    hint: "No outgoing connections from the sandbox.",
  },
  {
    id: "packages",
    label: "Packages only",
    hint: "Only the pip/npm registries are available for installing packages.",
  },
  {
    id: "approval",
    label: "With approval",
    hint: "Every new host requires your approval.",
  },
  {
    id: "full",
    label: "Full access",
    hint: "Outgoing connections are allowed; traffic is logged.",
  },
];
const internetLabel = (m: string | null | undefined) =>
  INTERNET_MODES.find((x) => x.id === m)?.label ?? m ?? "—";

const STATUS_LABELS: Record<string, string> = {
  pending: "Queued",
  queued: "Queued",
  running: "Running",
  done: "Completed",
  completed: "Completed",
  succeeded: "Completed",
  failed: "Error",
  error: "Error",
  cancelled: "Cancelled",
  canceled: "Cancelled",
  stopped: "Stopped",
  timeout: "Timed out",
};
const statusLabel = (s: string) => STATUS_LABELS[s] ?? s;
const isRunning = (s: string) =>
  s === "running" || s === "pending" || s === "queued";

const RESTART_POLICIES: { id: RestartPolicy; label: string }[] = [
  { id: "never", label: "Do not restart" },
  { id: "on-failure", label: "On failure" },
  { id: "always", label: "Always (service)" },
];

const fmtTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const fmtBytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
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
          Retry
        </button>
      </div>
    );
  if (loading)
    return (
      <p className="pf-muted" role="status">
        Loading…
      </p>
    );
  return null;
}

/** Arbitrary backend response (backup-verify / update-info / pre-update). */
function ResultView({ data }: { data: unknown }) {
  if (data === null || data === undefined)
    return <p className="pf-muted">Done.</p>;
  if (typeof data === "object") {
    const obj = data as Record<string, unknown>;
    const lines: string[] = [];
    if (typeof obj.ok === "boolean")
      lines.push(obj.ok ? "✓ All good" : "✗ There are problems");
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

/* ---------------- Terminal ---------------- */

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
    // ~7.8px per character at 13px monospace font.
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

  // On first open, pick up this chat's already running session.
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
        /* No session or the backend is not ready yet — show the create button. */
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

  // Resize by container width (screen rotation, window resize).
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
        name: "Terminal",
        command: "sh",
        restart_policy: "never",
        cols,
        rows: 24,
      });
      const id = data?.id ?? data?.task?.id ?? data?.item?.id;
      if (!id) throw Error("The server did not return a session id");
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
            Hide
          </button>
        </div>
      )}
      {!taskId ? (
        <div className="pf-card pf-stack">
          <p>
            Interactive shell session in the sandbox
            {chatId ? " of this chat" : ""}. Output updates every one and a half
            seconds.
          </p>
          <button
            type="button"
            className="primary pf-touch"
            disabled={busy}
            onClick={() => void create()}
          >
            <Terminal size={18} /> {busy ? "Starting…" : "Create session"}
          </button>
        </div>
      ) : (
        <>
          <div className="pf-row">
            <span className="pf-muted">
              Session · {status ? statusLabel(status) : "running"}
            </span>
            <span className="pf-spacer" />
            <button
              type="button"
              className="pf-touch"
              onClick={() => void reconnect()}
            >
              <RefreshCw size={16} /> Re-read
            </button>
            {running ? (
              <button
                type="button"
                className="pf-touch"
                disabled={busy}
                onClick={() => void stop()}
              >
                <Square size={16} /> Stop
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
                <Plus size={16} /> New session
              </button>
            )}
          </div>
          <pre
            ref={preRef}
            className="pf-term"
            aria-label="Terminal output"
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
              placeholder={running ? "Command and Enter" : "Session ended"}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Terminal input"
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
              aria-label="Ctrl+C — interrupt"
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

/* ---------------- Tasks ---------------- */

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
    <pre className="pf-term pf-term-small">{log || "No output yet."}</pre>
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
      name: name.trim() || (kind === "service" ? "Service" : "Task"),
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
        <h3>New task</h3>
        <label>
          Name
          <input
            className="pf-input"
            value={name}
            maxLength={80}
            placeholder="Nightly build"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Command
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
            Type
            <select
              className="pf-input"
              value={kind}
              onChange={(e) => setKind(e.target.value as "long" | "service")}
            >
              <option value="long">Long task</option>
              <option value="service">Service</option>
            </select>
          </label>
          <label className="pf-grow">
            Restart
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
          <Play size={18} /> Run
        </button>
      </form>

      <LoadState
        loading={items === null}
        error={error}
        onRetry={() => void load()}
      />
      {items !== null && items.length === 0 && (
        <p className="pf-muted">
          No long tasks or services{chatId ? " in this chat" : ""} yet.
        </p>
      )}
      {(items ?? []).map((task) => (
        <div className="pf-card pf-stack" key={task.id}>
          <div className="pf-row">
            <strong className="pf-grow">{task.name}</strong>
            <span className="pf-badge">
              {task.kind === "service" ? "Service" : "Task"}
            </span>
            <span className="pf-badge">{statusLabel(task.status)}</span>
          </div>
          <p className="pf-muted">
            Created {fmtTime(task.created_at)}
            {task.started_at && ` · started ${fmtTime(task.started_at)}`}
            {task.finished_at && ` · finished ${fmtTime(task.finished_at)}`}
            {task.exit_code !== null && ` · exit code ${task.exit_code}`}
            {task.restarts > 0 && ` · restarts ${task.restarts}`}
          </p>
          <div className="pf-row pf-wrap">
            <button
              type="button"
              className="pf-touch"
              aria-expanded={openLog === task.id}
              onClick={() => setOpenLog(openLog === task.id ? null : task.id)}
            >
              {openLog === task.id ? "Hide log" : "Log"}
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
                  <X size={16} /> Cancel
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
                  <Square size={16} /> Stop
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
                <RotateCcw size={16} /> Repeat
              </button>
            )}
          </div>
          {openLog === task.id && <TaskLog task={task} active={active} />}
        </div>
      ))}
    </div>
  );
}

/* ---------------- Permissions ---------------- */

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
  { id: "once", label: "Only now" },
  { id: "session", label: "For the session" },
  { id: "chat", label: "For this chat" },
  { id: "always", label: "Always" },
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
      aria-label={`${toolLabel(tool)} — ${scope === "global" ? "globally" : "this chat"}`}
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
        <h3>Awaiting approval</h3>
        {approvals !== null && approvals.length === 0 && (
          <p className="pf-muted">No requests — all quiet.</p>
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
                Expires {fmtTime(approval.expires_at)}
              </p>
            )}
            <label>
              Apply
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
                <Check size={18} /> Allow
              </button>
              <button
                type="button"
                className="pf-touch pf-grow"
                disabled={busy}
                onClick={() => void decide(approval, "rejected")}
              >
                <Ban size={18} /> Deny
              </button>
            </div>
          </div>
        ))}
      </section>

      {perms && (
        <section className="pf-card pf-stack">
          <h3>Permission matrix</h3>
          {!chatId && (
            <p className="pf-muted">
              Open a saved chat to set rules for it;
              global rules are always available.
            </p>
          )}
          <div className="pf-matrix-head" aria-hidden="true">
            <span>Tool</span>
            <span>Globally</span>
            <span>This chat</span>
            <span>Result</span>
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
                "Default",
              )}
              {decisionSelect(
                "chat",
                tool.id,
                perms.chat?.[tool.id],
                "Inherit",
              )}
              <span className="pf-badge">
                {decisionLabel(perms.effective?.[tool.id])}
              </span>
            </div>
          ))}
        </section>
      )}

      <section className="pf-card pf-stack">
        <h3>Decision log</h3>
        {journal !== null && journal.length === 0 && (
          <p className="pf-muted">No decisions have been made yet.</p>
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

/* ---------------- Internet and packages ---------------- */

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
      aria-label={scope === "global" ? "Global mode" : "Chat mode"}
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
          <h3>Internet mode</h3>
          <label>
            Globally
            {modeSelect("global", internet.global, "Default")}
          </label>
          <label>
            This chat
            {modeSelect("chat", internet.chat, "Inherit global")}
          </label>
          {!chatId && (
            <p className="pf-muted">
              Open a saved chat to set a mode just for it.
            </p>
          )}
          <p>
            Currently in effect:{" "}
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
            <Package size={18} /> Sandbox packages
          </h3>
          <p className="pf-muted">
            Used {fmtBytes(usedBytes)} of {fmtBytes(packages.quota_bytes)}
          </p>
          <div
            className="pf-quota"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(quotaPercent)}
            aria-label="Package quota usage"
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
              <p className="pf-muted">Nothing is installed.</p>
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
              <p className="pf-muted">Nothing is installed.</p>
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
                Registry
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
                Space-separated packages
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
              {busy ? "Installing…" : "Install"}
            </button>
          </form>
          <button
            type="button"
            className="pf-touch"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Reset all installed sandbox packages? They can be installed again.",
                )
              )
                void act(() => api("platform/packages/reset", "POST", {}));
            }}
          >
            <Trash2 size={16} /> Reset packages
          </button>
        </section>
      )}

      <section className="pf-card pf-stack">
        <div className="pf-row">
          <h3 className="pf-grow">Egress traffic log</h3>
          <button
            type="button"
            className="pf-touch"
            disabled={busy}
            aria-label="Refresh log"
            onClick={() => void load()}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        {egress !== null && egress.length === 0 && (
          <p className="pf-muted">No outgoing connections yet.</p>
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

/* ---------------- Health ---------------- */

type HealthData = {
  ok: boolean;
  version?: string;
  components: Record<string, { ok: boolean; detail?: string | null }>;
};
const COMPONENT_LABELS: Record<string, string> = {
  db: "Database",
  redis: "Redis",
  disk: "Disk",
  runner: "Task runner",
  runner_spool: "Runner queue",
  sandbox: "Sandbox",
  egress: "Egress traffic",
  egress_policy: "Egress policy",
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
              {health.ok ? "✓ Server is healthy" : "✗ There are problems"}
            </h3>
            {health.version && (
              <span className="pf-badge">version {health.version}</span>
            )}
            <button
              type="button"
              className="pf-touch"
              aria-label="Refresh status"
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
                {comp.ok ? "Working" : "Problem"}
              </span>
            </div>
          ))}
        </section>
      )}

      <section className="pf-card pf-stack">
        <h3>Backup</h3>
        <p className="pf-muted">
          Integrity check of the latest backup without restoring it.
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
          {busy === "backup" ? "Checking…" : "Verify backup"}
        </button>
        {backupResult !== undefined && <ResultView data={backupResult} />}
      </section>

      <section className="pf-card pf-stack">
        <h3>Update</h3>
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
          {busy === "update-info" ? "Checking…" : "Check for updates"}
        </button>
        {updateInfo !== undefined && <ResultView data={updateInfo} />}
        <button
          type="button"
          className="pf-touch"
          disabled={!!busy}
          onClick={() => {
            if (
              window.confirm(
                "Prepare the server for an update (backup and checks)? The update itself is not started.",
              )
            )
              void run(
                "pre-update",
                () => api("platform/pre-update", "POST", {}),
                setPreUpdateResult,
              );
          }}
        >
          {busy === "pre-update" ? "Preparing…" : "Prepare for update"}
        </button>
        {preUpdateResult !== undefined && <ResultView data={preUpdateResult} />}
      </section>
    </div>
  );
}

/* ---------------- The whole sheet ---------------- */

const TABS = [
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "tasks", label: "Tasks", icon: ListChecks },
  { id: "permissions", label: "Permissions", icon: ShieldCheck },
  { id: "internet", label: "Internet", icon: Globe },
  { id: "health", label: "Health", icon: Activity },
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
      title="Platform"
      backLabel="Chat"
      fullscreen
    >
      <style>{PF_CSS}</style>
      <div className="pf-root">
        <div className="pf-tabs" role="group" aria-label="Platform sections">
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
        {/* Tabs are not unmounted: the terminal session and logs survive
            switching; polling runs only for the active tab. */}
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

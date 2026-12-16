import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  ChevronRight,
  Globe,
  History,
  ListOrdered,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import "./Pilot.css";
import Remote from "./Remote";

const actions = {
  point: "Tap at a point",
  click: "Tap",
  fill: "Enter text",
  select: "Choose an option",
  wait: "Wait for an element",
  scroll: "Scroll",
  extract: "Extract text",
  snapshot: "Take a snapshot",
  tab: "Go to tab",
  back: "Back",
  newtab: "Open a tab",
};
type Action = keyof typeof actions;
type Step = { action: Action; selector: string; value: string };
type Draft = { id?: string; name: string; url: string; steps: Step[] };
type Run = {
  job_id: string;
  name: string;
  status: string;
  created_at: string;
  log: string[];
  text: string;
  images: number;
  error: string;
};
type BlockedItem = {
  id: number;
  host: string;
  reason: string;
  job_id: string;
  created_at: string;
};
type Data = {
  enabled: boolean;
  policy?: "public" | "allowlist" | "off";
  hosts: string[];
  blocked?: BlockedItem[];
  sessions?: { id: string; name: string; domain: string; cookie_count: number; updated?: string }[];
  flows: Required<Draft>[];
  runs: Run[];
};
type Props = { chatId: string; onInsert: (s: string) => void };
const empty: Draft = { name: "", url: "", steps: [] };
const valueLabels: Partial<Record<Action, string>> = {
  point: "X,Y coordinates · 1366×840",
  fill: "Text or search query",
  select: "Option value (value)",
  scroll: "Pixels · from −4000 to 4000",
  tab: "Tab number · from 0",
  newtab: "New tab address",
};
const needsSelector = (action: Action) =>
  ["click", "fill", "select", "wait", "extract"].includes(action);
const newStep = (action: Action): Step => ({
  action,
  selector: "",
  value: action === "scroll" ? "600" : action === "tab" ? "0" : "",
});
const statuses: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
const date = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function allowed(address: string, hosts: string[], policy = "public") {
  try {
    const u = new URL(address);
    return (
      /^https:\/\//i.test(address) &&
      !u.username &&
      !u.password &&
      !u.port &&
      (policy === "public" || hosts.includes(u.hostname))
    );
  } catch {
    return false;
  }
}

function validate(flow: Draft, hosts: string[], policy = "public") {
  if (!flow.name.trim() || flow.name.length > 64)
    return "Enter a name of up to 64 characters.";
  const urlError =
    policy === "allowlist"
      ? "An HTTPS address with an exact name from the list is required, without a login or a non-standard port."
      : "A public HTTPS address (port 443) is required, without a login or password in the URL.";
  if (!allowed(flow.url.trim(), hosts, policy)) return urlError;
  if (flow.steps.length > 20) return "A scenario can have at most 20 steps.";
  if (flow.steps.filter((s) => s.action === "snapshot").length > 3)
    return "Keep up to three snapshots: the fourth is taken at the end.";
  for (const [i, { action, selector, value }] of flow.steps.entries()) {
    const at = `Step ${i + 1}. `;
    if (needsSelector(action) && (!selector.trim() || selector.length > 250))
      return at + "Enter a CSS selector of up to 250 characters.";
    if (valueLabels[action] && (!value.trim() || value.length > 500))
      return at + "Enter a value of up to 500 characters.";
    if (action === "fill" && /password|passwd|\u043f\u0430\u0440\u043e\u043b\u044c/i.test(selector))
      return at + "Password fields must not be filled.";
    if (action === "newtab" && !allowed(value.trim(), hosts, policy))
      return at + urlError;
    if (
      action === "scroll" &&
      (!/^-?\d+$/.test(value) || Math.abs(Number(value)) > 4000)
    )
      return at + "Enter an integer from −4000 to 4000.";
    if (
      action === "tab" &&
      (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    )
      return at + "Tab numbering starts at 0.";
  }
  return "";
}

async function request<T>(
  path: string,
  method: string,
  signal: AbortSignal,
  body?: Draft,
): Promise<T> {
  const res = await fetch("/api/pilot" + path, {
    method,
    signal,
    cache: "no-store",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok)
    throw new Error(
      typeof data?.detail === "string"
        ? data.detail
        : `Server error (${res.status})`,
    );
  if (method !== "DELETE" && !data) throw new Error("No response from the server.");
  return data;
}
const message = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError || e instanceof DOMException)
    ? e.message
    : "Check your connection and refresh the data.";

export default function Pilot({ chatId, onInsert }: Props) {
  return chatId ? (
    <Console key={chatId} chatId={chatId} onInsert={onInsert} />
  ) : (
    <p>Create a chat to set up browser scenarios.</p>
  );
}

function Console({ chatId, onInsert }: Props) {
  const query = "?chat_id=" + encodeURIComponent(chatId);
  const [data, setData] = useState<Data>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [remote, setRemoteView] = useState(false);
  const [history, setHistory] = useState(false);
  const [runId, setRunId] = useState("");
  const [flowId, setFlowId] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    setNotice("");
    request<Data>(
      query,
      "GET",
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    )
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [query, revision]);

  const {
    flows = [],
    runs = [],
    hosts = [],
    blocked = [],
    sessions = [],
    enabled = false,
    policy = "public",
  } = data || {};
  const [checkUrl, setCheckUrl] = useState("");
  const [checkMsg, setCheckMsg] = useState("");
  const selected =
    flowId === undefined ? flows[0] : flows.find((f) => f.id === flowId);
  const flow = draft ?? selected ?? empty;
  const run = runs.find((r) => r.job_id === runId) ?? runs[0];
  const ready = enabled && (policy === "public" || hosts.length > 0);
  const snapshots = flow.steps.filter((s) => s.action === "snapshot").length;
  const dirty = !!draft;
  const problem = validate(flow, hosts, policy);

  async function verifyAddress() {
    if (!checkUrl.trim()) return;
    setCheckMsg("Checking…");
    try {
      const r = await fetch("/api/browser/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: checkUrl.trim() }),
      });
      const d = await r.json();
      setCheckMsg(
        d.ok
          ? `✅ Address allowed (${d.host}, policy: ${d.policy})`
          : `⛔ Rejected: ${d.reason || "denied by policy"}`,
      );
    } catch {
      setCheckMsg("Failed to check the address.");
    }
  }

  function clear() {
    setDeleting(false);
    setError("");
    setNotice("");
  }
  function choose(id: string) {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    clear();
    setDraft(undefined);
    setFlowId(id);
  }
  function edit(patch: Partial<Draft>) {
    clear();
    setDraft({ ...flow, ...patch });
  }
  function updateStep(i: number, patch: Partial<Step>) {
    edit({
      steps: flow.steps.map((step, n) =>
        i === n ? { ...step, ...patch } : step,
      ),
    });
  }
  function move(i: number, to: number) {
    const steps = flow.steps.slice();
    [steps[i], steps[to]] = [steps[to], steps[i]];
    edit({ steps });
  }

  async function commit(remove: boolean) {
    if (!data || busy) return;
    if (!remove && problem) return setError(problem);
    clear();
    setBusy(true);
    try {
      const signal = AbortSignal.timeout(20000);
      if (remove && flow.id) {
        await request(
          "/" + encodeURIComponent(flow.id) + query,
          "DELETE",
          signal,
        );
        setData({ ...data, flows: flows.filter((f) => f.id !== flow.id) });
        setFlowId(undefined);
        setNotice("Scenario deleted.");
      } else {
        const body = {
          ...flow,
          name: flow.name.trim(),
          url: flow.url.trim(),
          steps: flow.steps.map((s) => ({
            ...s,
            selector: s.selector.trim(),
            value: s.action === "newtab" ? s.value.trim() : s.value,
          })),
        };
        const { id } = await request<{ id: string }>(
          query,
          "POST",
          signal,
          body,
        );
        if (!id) throw new Error("No scenario ID was returned. Refresh the list.");
        const saved = { ...body, id };
        setData({
          ...data,
          flows: flow.id
            ? flows.map((f) => (f.id === flow.id ? saved : f))
            : [saved, ...flows],
        });
        setFlowId(id);
        setNotice("Scenario saved.");
      }
      setDraft(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  if (remote)
    return (
      <Remote
        chatId={chatId}
        hosts={hosts}
        back={() => {
          setRemoteView(false);
          refresh((n) => n + 1);
        }}
      />
    );
  return (
    <div className="pilot">
      {ready && (
        <button
          type="button"
          className="primary"
          onClick={() => setRemoteView(true)}
        >
          Open the live window
        </button>
      )}
      <div className="pl-bar">
        <div className="pl-switch">
          <button
            type="button"
            aria-pressed={!history}
            onClick={() => {
              setHistory(false);
              clear();
            }}
          >
            <ListOrdered />
            Scenarios
          </button>
          <button
            type="button"
            aria-pressed={history}
            onClick={() => {
              setHistory(true);
              clear();
            }}
          >
            <History />
            Runs
          </button>
        </div>
        {data && (
          <span className="pl-state" data-ready={ready}>
            {ready ? "Browser available" : "Running is unavailable"}
          </span>
        )}
        <button
          type="button"
          className="pl-icon"
          title="Refresh"
          aria-label="Refresh"
          disabled={busy}
          onClick={() => {
            setDeleting(false);
            refresh((n) => n + 1);
          }}
        >
          <RefreshCw className={busy ? "pl-spin" : ""} />
        </button>
      </div>
      {!data && busy && <p role="status">Loading…</p>}
      {data && (
        <div
          style={{
            padding: "12px 14px",
            borderRadius: 12,
            background: "var(--ios-bg-secondary)",
            border: "0.5px solid var(--ios-separator)",
            display: "grid",
            gap: 8,
            fontSize: "var(--ios-footnote)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <strong>
              Browser policy:{" "}
              {policy === "public"
                ? "public (any public HTTPS)"
                : policy === "allowlist"
                  ? `allowlist (${hosts.length} domains)`
                  : "off (disabled)"}
            </strong>
            <span style={{ color: "var(--ios-label-secondary)" }}>
              Changed in .env (BROWSER_POLICY) + ./cloud.sh up
            </span>
          </div>
          {policy === "allowlist" && hosts.length > 0 && (
            <div style={{ color: "var(--ios-label-secondary)" }}>
              Allowed domains: {hosts.join(", ")}
            </div>
          )}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <input
              value={checkUrl}
              onChange={(e) => setCheckUrl(e.target.value)}
              placeholder="https://example.org/ — check whether an address is reachable"
              style={{
                flex: "1 1 200px",
                minHeight: 38,
                padding: "6px 10px",
                borderRadius: 9,
                border: "0.5px solid var(--ios-separator)",
                background: "var(--ios-bg)",
              }}
            />
            <button
              type="button"
              className="ios-btn secondary compact"
              onClick={() => void verifyAddress()}
            >
              Check address
            </button>
          </div>
          {checkMsg && <div>{checkMsg}</div>}
          {sessions.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: "pointer", fontSize: 13 }}>
                Saved sessions and cookies ({sessions.length})
              </summary>
              <div style={{ display: "grid", gap: 6, marginTop: 6, fontSize: 12.5 }}>
                {sessions.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <span>
                      <strong>{s.name}</strong> · {s.domain} ({s.cookie_count} cookies)
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await fetch(`/api/browser/sessions/${s.id}`, { method: "DELETE" });
                        refresh((r) => r + 1);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </details>
          )}
          {blocked.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", color: "var(--ios-orange)" }}>
                Blocked log ({blocked.length})
              </summary>
              <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
                {blocked.slice(0, 10).map((b) => (
                  <div key={b.id} style={{ color: "var(--ios-label-secondary)" }}>
                    <strong>{b.host}</strong> — {b.reason} · {date(b.created_at)}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      {data && !ready && (
        <p className="pl-warning">
          {!enabled
            ? "The browser is disabled on the server."
            : "There are no allowed sites on the server."}{" "}
          Ask the administrator to set up access.
        </p>
      )}
      {(!data || history) && error && <p role="alert">{error}</p>}
      {data &&
        (history && !run ? (
          <div className="pl-empty">
            <History />
            <h3>No runs yet</h3>
            <p>
              Send the command from the draft, then refresh the list. Snapshots,
              text, and the log will appear here.
            </p>
          </div>
        ) : (
          <div className="pl-layout">
            <div className="pl-rail">
              {!history && (
                <button
                  type="button"
                  className="pl-add"
                  disabled={busy}
                  onClick={() => choose("")}
                >
                  <Plus />
                  New scenario
                </button>
              )}
              <div className="pl-list">
                {history
                  ? runs.map((r) => (
                      <button
                        type="button"
                        key={r.job_id}
                        aria-pressed={run?.job_id === r.job_id}
                        onClick={() => setRunId(r.job_id)}
                      >
                        <span>
                          <strong>{r.name}</strong>
                          <small>
                            {date(r.created_at)} ·{" "}
                            {statuses[r.status] || r.status}
                          </small>
                        </span>
                        <ChevronRight />
                      </button>
                    ))
                  : flows.map((f) => (
                      <button
                        type="button"
                        key={f.id}
                        aria-pressed={flow.id === f.id}
                        disabled={busy}
                        onClick={() => {
                          if (flow.id !== f.id) choose(f.id);
                        }}
                      >
                        <Globe />
                        <span>
                          <strong>{f.name}</strong>
                          <small>
                            {f.url.replace(/^https:\/\//i, "").split("/")[0]}
                          </small>
                        </span>
                      </button>
                    ))}
                {!history && !flows.length && (
                  <p>Saved scenarios for this chat will appear here.</p>
                )}
              </div>
              {history ? (
                <select
                  className="pl-picker"
                  aria-label="Choose a run"
                  value={run?.job_id}
                  onChange={(e) => setRunId(e.target.value)}
                >
                  {runs.map((r) => (
                    <option key={r.job_id} value={r.job_id}>
                      {date(r.created_at)} · {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                !!flows.length && (
                  <select
                    className="pl-picker"
                    aria-label="Choose a scenario"
                    value={flow.id || ""}
                    disabled={busy}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="">New scenario</option>
                    {flows.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                )
              )}
            </div>
            {history ? (
              <Report key={run.job_id + ":" + revision} run={run} />
            ) : (
              <form
                className="pl-panel"
                autoComplete="off"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!deleting && dirty) void commit(false);
                }}
              >
                <div className="pl-row">
                  <h3>{flow.id ? "Scenario settings" : "New scenario"}</h3>
                  {flow.id && (
                    <button
                      type="button"
                      className="pl-icon"
                      title="Delete scenario"
                      aria-label="Delete scenario"
                      disabled={busy}
                      onClick={() => setDeleting(true)}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
                {deleting && (
                  <div className="pl-row pl-warning">
                    Delete the scenario "{flow.name}"?
                    <button type="button" onClick={() => setDeleting(false)}>
                      Cancel
                    </button>
                    <button type="button" onClick={() => void commit(true)}>
                      Delete
                    </button>
                  </div>
                )}
                <p className="pl-safety">
                  <ShieldCheck />
                  Public pages and GET requests only. Do not sign in to sites or
                  enter passwords or other secrets.
                </p>
                <fieldset disabled={busy}>
                  <label>
                    Name
                    <input
                      value={flow.name}
                      maxLength={64}
                      placeholder="For example, News of the day"
                      onChange={(e) => edit({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    Start address
                    <input
                      type="url"
                      value={flow.url}
                      spellCheck={false}
                      placeholder={`https://${hosts[0] || "…"}/`}
                      onChange={(e) => edit({ url: e.target.value })}
                    />
                  </label>
                  {!!hosts.length && (
                    <div className="pl-hosts">
                      Allowed only:
                      {hosts.map((h) => (
                        <button
                          type="button"
                          key={h}
                          onClick={() => edit({ url: `https://${h}/` })}
                        >
                          {h}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="pl-row">
                    <h3>
                      Steps <small>{flow.steps.length} / 20</small>
                    </h3>
                    <small className="pl-count">
                      <Camera />
                      {snapshots + 1} / 4 including the final one
                    </small>
                  </div>
                  {flow.steps.map((s, i) => (
                    <div className="pl-step" key={i}>
                      <div className="pl-stepbar">
                        <span>{String(i + 1).padStart(2, "0")}</span>
                        <select
                          aria-label={`Action ${i + 1}`}
                          value={s.action}
                          onChange={(e) =>
                            updateStep(i, newStep(e.target.value as Action))
                          }
                        >
                          {Object.entries(actions).map(([a, name]) => (
                            <option
                              key={a}
                              value={a}
                              disabled={
                                a === "snapshot" &&
                                snapshots >= 3 &&
                                s.action !== a
                              }
                            >
                              {name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="pl-icon"
                          title="Move up"
                          aria-label={`Step ${i + 1} up`}
                          disabled={!i}
                          onClick={() => move(i, i - 1)}
                        >
                          <ArrowUp />
                        </button>
                        <button
                          type="button"
                          className="pl-icon"
                          title="Move down"
                          aria-label={`Step ${i + 1} down`}
                          disabled={i === flow.steps.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          <ArrowDown />
                        </button>
                        <button
                          type="button"
                          className="pl-icon"
                          title="Delete step"
                          aria-label={`Delete step ${i + 1}`}
                          onClick={() =>
                            edit({
                              steps: flow.steps.filter((_, n) => n !== i),
                            })
                          }
                        >
                          <X />
                        </button>
                      </div>
                      <div className="pl-fields">
                        {needsSelector(s.action) && (
                          <label>
                            CSS selector
                            <input
                              spellCheck={false}
                              maxLength={250}
                              placeholder={
                                s.action === "fill"
                                  ? 'input[name="q"]'
                                  : s.action === "click"
                                    ? "button.search"
                                    : "article h2"
                              }
                              value={s.selector}
                              onChange={(e) =>
                                updateStep(i, { selector: e.target.value })
                              }
                            />
                          </label>
                        )}
                        {valueLabels[s.action] && (
                          <label>
                            {valueLabels[s.action]}
                            <input
                              type={s.action === "newtab" ? "url" : "text"}
                              inputMode={
                                s.action === "tab" ? "numeric" : undefined
                              }
                              placeholder={
                                s.action === "newtab" ? "https://…" : undefined
                              }
                              maxLength={500}
                              value={s.value}
                              onChange={(e) =>
                                updateStep(i, { value: e.target.value })
                              }
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="pl-add"
                    disabled={flow.steps.length >= 20}
                    onClick={() =>
                      edit({ steps: [...flow.steps, newStep("click")] })
                    }
                  >
                    <Plus />
                    Add step
                  </button>
                </fieldset>
                {error && <p role="alert">{error}</p>}
                {notice && (
                  <p role="status">
                    <Check />
                    {notice}
                  </p>
                )}
                <div className="pl-actions">
                  {dirty && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        clear();
                        setDraft(undefined);
                      }}
                    >
                      Reset
                    </button>
                  )}
                  <button
                    type="submit"
                    className={dirty || !flow.id ? "primary" : ""}
                    disabled={busy || !dirty || !hosts.length || deleting}
                  >
                    <Save />
                    Save
                  </button>
                  {flow.id && (
                    <button
                      type="button"
                      disabled={
                        busy || !ready || dirty || deleting || !!problem
                      }
                      onClick={() => onInsert("/guide " + flow.id + " ")}
                    >
                      With a pause at the start
                    </button>
                  )}
                  {flow.id && (
                    <button
                      type="button"
                      className={!dirty ? "primary" : ""}
                      disabled={
                        busy || !ready || dirty || deleting || !!problem
                      }
                      onClick={() => onInsert("/browse " + flow.id + " ")}
                    >
                      <SquarePen />To draft
                    </button>
                  )}
                </div>
                <p>
                  {flow.id && !dirty && ready && problem
                    ? problem
                    : "After sending, tap 'Watch browser' in the chat. For short scenarios, choose 'With a pause at the start'. To run on a schedule, use 'To draft'."}
                </p>
              </form>
            )}
          </div>
        ))}
    </div>
  );
}

function Report({ run }: { run: Run }) {
  const [index, setIndex] = useState(0);
  const [broken, setBroken] = useState(false);
  const src = `/api/pilot/image/${encodeURIComponent(run.job_id)}/${index}`;
  return (
    <section className="pl-panel">
      <div className="pl-row">
        <h3>{run.name}</h3>
        <span className="pl-state" data-ready={run.status === "done"}>
          {statuses[run.status] || run.status}
        </span>
      </div>
      <small>{date(run.created_at)}</small>
      {run.error && <p role="alert">{run.error}</p>}
      {run.images > 0 && (
        <div className="pl-shots">
          <div className="pl-row">
            <h3>Snapshots</h3>
            <div className="pl-switch">
              {Array.from({ length: Math.min(4, run.images) }, (_, n) => (
                <button
                  type="button"
                  key={n}
                  aria-label={`Snapshot ${n + 1}`}
                  aria-pressed={n === index}
                  onClick={() => {
                    setBroken(false);
                    setIndex(n);
                  }}
                >
                  {n + 1}
                </button>
              ))}
            </div>
          </div>
          {broken ? (
            <p role="alert">The snapshot is unavailable. Refresh the list.</p>
          ) : (
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              title="Open full size"
            >
              <img
                key={src}
                src={src}
                alt={`Snapshot ${index + 1} of ${run.images}`}
                onError={() => setBroken(true)}
              />
            </a>
          )}
        </div>
      )}
      <h3>Log</h3>
      {run.log.length ? (
        <pre>{run.log.join("\n")}</pre>
      ) : (
        <p>No entries yet.</p>
      )}
      {run.text && (
        <>
          <h3>Page text</h3>
          <pre dir="auto">{run.text}</pre>
        </>
      )}
    </section>
  );
}

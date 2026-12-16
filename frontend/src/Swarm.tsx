import { useEffect, useRef, useState } from "react";
import { RefreshCw, GitFork, Send, Square, Combine } from "lucide-react";
import "./Swarm.css";

const labels = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
type Agent = { id: string; name: string; instructions: string };
type Turn = {
  id: string;
  agent: string;
  question: string;
  answer: string | null;
  status: keyof typeof labels;
  error: string | null;
};
type Session = {
  id: string;
  goal: string;
  brief: string;
  profile: string;
  members: Agent[];
  snapshots: { name: string; text: string }[];
  turns: Turn[];
};
type Catalog = {
  model: {
    name: string;
    profile: string;
    budget: number | null;
    spent: number;
    unpriced: number;
    input_rate: number | null;
    output_rate: number | null;
    blocked: boolean;
  };
  agents: Agent[];
  files: { id: string; name: string; chars: number }[];
  sessions: { id: string; goal: string; created_at: string }[];
  current: Session | null;
  limit: number;
};
const active = (t: Turn) => t.status === "queued" || t.status === "running";
const toggle = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
async function api(path: string, method = "GET", data?: object) {
  const res = await fetch("/api/swarm/" + path, {
    method,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
  });
  const value = await res.json().catch(() => null);
  if (!res.ok || !value)
    throw Error(
      typeof value?.detail === "string"
        ? value.detail
        : "Request error. Check the fields and refresh the data.",
    );
  return value;
}
const why = (e: unknown) =>
  e instanceof Error && e.name === "Error"
    ? e.message
    : "No connection. Refresh the data before resending.";

export default function Swarm({ chatId }: { chatId: string }) {
  return chatId ? (
    <Panel key={chatId} cid={encodeURIComponent(chatId)} />
  ) : (
    <p>Open a saved chat to run sub-agents.</p>
  );
}
function Panel({ cid }: { cid: string }) {
  const [state, set] = useState<Catalog>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [goal, setGoal] = useState("");
  const [brief, setBrief] = useState("");
  const [agents, pick] = useState<string[]>([]);
  const [files, attach] = useState<string[]>([]);
  const [drafts, write] = useState<Record<string, string>>({});
  const version = useRef(0);
  const [refresh, refreshIn] = useState(0);
  const s = state?.current;
  const sid = s?.id || "";
  const pending = s?.turns.filter(active) ?? [];
  async function load(id: string, quiet = false) {
    const n = ++version.current;
    try {
      const data: Catalog = await api(
        cid + (id ? "?session=" + encodeURIComponent(id) : ""),
      );
      if (n !== version.current) return;
      set(data);
      if (!quiet) {
        fail("");
        if (!id) {
          pick((old) => old.filter((i) => data.agents.some((a) => a.id === i)));
          attach((old) =>
            old.filter((i) => data.files.some((f) => f.id === i)),
          );
        }
      }
    } catch (e) {
      if (n === version.current) {
        fail(why(e));
        refreshIn((i) => i + 1);
      }
    }
  }
  useEffect(() => {
    void load("");
    return () => {
      version.current++;
    };
  }, [cid]);
  useEffect(() => {
    if (!pending.length || busy) return;
    const timer = window.setTimeout(() => void load(sid, true), 2400);
    return () => window.clearTimeout(timer);
  }, [state, busy, refresh]);
  async function act(path: string, data?: object) {
    version.current++;
    lock(true);
    fail("");
    try {
      const result = await api(cid + path, data ? "POST" : "DELETE", data);
      if (!path) {
        setGoal("");
        setBrief("");
        pick([]);
        attach([]);
      }
      if (data && "agent" in data)
        write((old) => ({ ...old, [sid + data.agent]: "" }));
      await load(result.id || sid);
    } catch (e) {
      fail(why(e));
    } finally {
      lock(false);
    }
  }
  if (!state)
    return (
      <div className="swarm">
        {error || "Loading…"}
        {error && <button onClick={() => void load("")}>Retry</button>}
      </div>
    );
  const { model: m } = state;
  const consent = { profile: m.profile, consent: true };
  const changed = !!s && s.profile !== m.profile;
  const disabled = busy || changed || m.blocked;
  const canSum =
    new Set(
      s?.turns
        .filter((t) => t.agent !== "summary" && t.status === "done")
        .map((t) => t.agent),
    ).size >= 2;
  const full = !!s && s.turns.length >= state.limit;
  const stop = (id?: string) =>
    act("/" + sid + "/pending" + (id ? "?turn=" + id : ""));
  return (
    <div className="swarm" aria-busy={busy}>
      <div className="sw-line">
        <select
          aria-label="Session"
          value={sid}
          disabled={busy}
          onChange={(e) => void load(e.target.value)}
        >
          <option value="">＋ New session</option>
          {state.sessions.map((r) => (
            <option value={r.id} key={r.id}>
              {new Date(r.created_at).toLocaleString("en-US")} · {r.goal}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label="Refresh sessions"
          disabled={busy}
          onClick={() => void load(sid)}
        >
          <RefreshCw />
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="sw-cost">
        <strong>
          {m.name} · {m.profile.split(" · ").slice(0, 2).join(" · ")}
        </strong>{" "}
        ·{" "}
        {m.input_rate === null
          ? "price not set"
          : `$${m.input_rate} input / $${m.output_rate} output per 1M tokens`}
        <br />
        Accounted in chat: ${m.spent}
        {m.unpriced ? ` · unpriced: ${m.unpriced}` : ""} ·{" "}
        {m.budget === null
          ? "no USD limit"
          : `limit $${m.budget}, calls run one by one; the last may exceed the limit`}
        {m.blocked && (
          <div role="alert">Check the limit and rate in "Models".</div>
        )}
        {changed && <div role="alert">Restore the session model: {s?.profile}</div>}
      </div>
      {!s ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act("", { ...consent, goal, brief, agents, files });
          }}
        >
          <p>
            One goal, separate dialogs. Each receives the shared brief and the selected
            snapshots, without chat history or tools.
          </p>
          <label>
            Goal
            <textarea
              required
              disabled={busy}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              maxLength={2000}
              rows={2}
              placeholder="How to launch a pilot in two weeks?"
            />
          </label>
          <label>
            Shared brief · optional
            <textarea
              disabled={busy}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              maxLength={8000}
              rows={3}
              placeholder="Context, constraints, answer format"
            />
          </label>
          <fieldset disabled={busy}>
            <legend>Specialists · {agents.length} of 4, minimum 2</legend>
            {state.agents.map((a) => (
              <label key={a.id} className="sw-choice">
                <input
                  type="checkbox"
                  checked={agents.includes(a.id)}
                  disabled={!agents.includes(a.id) && agents.length >= 4}
                  onChange={() => pick(toggle(agents, a.id))}
                />
                <span>
                  {a.name}
                  {a.id.length < 32 ? " · basic" : ""}
                  <small>{a.instructions}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {state.files.length > 0 && (
            <details>
              <summary>File snapshots · {files.length} of 3</summary>
              <p>
                The first 6,000 characters of each file's text. Snapshots will be kept in the
                session even after the original is deleted.
              </p>
              {state.files.map((f) => (
                <label key={f.id} className="sw-choice">
                  <input
                    type="checkbox"
                    checked={files.includes(f.id)}
                    disabled={
                      busy || (!files.includes(f.id) && files.length >= 3)
                    }
                    onChange={() => attach(toggle(files, f.id))}
                  />
                  {f.name} · {f.chars} chars
                </label>
              ))}
            </details>
          )}
          <small>
            Launching will send data to the selected model. One call per specialist;
            synthesis and follow-ups are charged separately.
          </small>
          <button
            className="primary"
            type="submit"
            disabled={disabled || !goal.trim() || agents.length < 2}
          >
            <GitFork />
            Run · {agents.length} calls
          </button>
        </form>
      ) : (
        <>
          <strong className="sw-text">{s.goal}</strong>
          <details>
            <summary>Shared brief and snapshots · {s.snapshots.length}</summary>
            <div className="sw-text">{s.brief || "No brief"}</div>
            {s.snapshots.map((f, i) => (
              <details key={i}>
                <summary>{f.name}</summary>
                <div className="sw-text">{f.text}</div>
              </details>
            ))}
          </details>
          <div className="sw-line">
            <small aria-live="polite">
              Steps: {s.turns.length} / {state.limit} · running:{" "}
              {pending.length}
            </small>
            {pending.length > 0 && (
              <button type="button" disabled={busy} onClick={() => void stop()}>
                <Square />
                Stop all
              </button>
            )}
          </div>
          {pending.length > 0 && (
            <small>
              Requests already sent may still be charged after cancellation.
            </small>
          )}
          {[
            ...s.members,
            { id: "summary", name: "Synthesis", instructions: "" },
          ].map((a) => {
            const rows = s.turns.filter((t) => t.agent === a.id);
            const last = rows.at(-1);
            const key = sid + a.id;
            const question = drafts[key] || "";
            const summary = a.id === "summary";
            return (
              <div className="sw-card" key={key}>
                <div className="sw-line">
                  <strong>{a.name}</strong>
                  {last && (
                    <span className={"sw-" + last.status}>
                      {labels[last.status]}
                    </span>
                  )}
                </div>
                {!summary && (
                  <details>
                    <summary>Specialist role</summary>
                    <p>{a.instructions}</p>
                  </details>
                )}
                {rows.map((t, i) => {
                  const body = (
                    <>
                      {t.question && (
                        <div className="sw-text sw-q">{t.question}</div>
                      )}
                      {t.answer && <div className="sw-text">{t.answer}</div>}
                      {t.error && <p className="sw-failed">{t.error}</p>}
                      {active(t) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void stop(t.id)}
                        >
                          <Square />
                          Stop
                        </button>
                      )}
                    </>
                  );
                  return t === last ? (
                    <div key={t.id}>{body}</div>
                  ) : (
                    <details key={t.id}>
                      <summary>
                        Step {i + 1} · {labels[t.status]} ·{" "}
                        {t.question.slice(0, 50) ||
                          (summary ? "Synthesis" : "Shared goal")}
                      </summary>
                      {body}
                    </details>
                  );
                })}
                {summary ? (
                  <>
                    <small>
                      The same model will receive the latest successful answer of each participant
                      and their question. Answers from at least two
                      specialists are required.
                    </small>
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        disabled || full || pending.length > 0 || !canSum
                      }
                      onClick={() =>
                        void act("/" + sid + "/synthesis", consent)
                      }
                    >
                      <Combine />
                      {last ? "Update" : "Build"} synthesis · 1 call
                    </button>
                  </>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act("/" + sid + "/ask", {
                        ...consent,
                        agent: a.id,
                        question,
                      });
                    }}
                  >
                    <textarea
                      rows={2}
                      maxLength={4000}
                      disabled={busy || full}
                      value={question}
                      aria-label={"Follow-up: " + a.name}
                      placeholder="Ask only this specialist…"
                      onChange={(e) =>
                        write({ ...drafts, [key]: e.target.value })
                      }
                    />
                    <button
                      type="submit"
                      disabled={
                        disabled ||
                        full ||
                        !question.trim() ||
                        pending.some(
                          (t) => t.agent === a.id || t.agent === "summary",
                        )
                      }
                    >
                      <Send />
                      Send · 1 call
                    </button>
                  </form>
                )}
              </div>
            );
          })}
          {full && <p>Step limit reached. Start a new session.</p>}
        </>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Trash2, Pause, Play } from "lucide-react";
import "./Automations.css";

type Rule = {
  id: string;
  chat_id: string;
  prompt: string;
  cron: string | null;
  tz: string;
  source_id: string | null;
  forward_result: boolean;
  paused: boolean;
  next_at: string | null;
  remaining: number | null;
  starts_at?: string;
  ends_at?: string;
  skip_late: boolean;
};
type State = {
  chats: { id: string; title: string }[];
  rules: Rule[];
  runs: {
    job_id: string;
    chat_id: string;
    created_at: string;
    prompt: string;
    status: string;
  }[];
};
const status: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    dateStyle: "short",
    timeStyle: "short",
  });
const local = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const zones =
  (
    Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf?.("timeZone") || [];
async function api(method = "GET", id = "", body?: object) {
  const response = await fetch(
    "/api/automations" +
      (id ? "/" + id.split("/").map(encodeURIComponent).join("/") : ""),
    {
      cache: "no-store",
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw Error(
      typeof data?.detail === "string"
        ? data.detail
        : "Failed to get a response from the server",
    );
  return data;
}
const message = (e: unknown) =>
  e instanceof TypeError || e instanceof DOMException
    ? "Check your connection to the server"
    : String((e as Error).message);

export default function Automations({ chatId }: { chatId: string }) {
  const [state, setState] = useState<State>();
  const [target, setTarget] = useState(chatId);
  const [chain, setChain] = useState(false);
  const [error, setError] = useState("");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("Rules");
  const version = useRef(0);
  async function refresh() {
    const seq = ++version.current;
    try {
      const data: State = await api();
      if (seq !== version.current) return;
      setState(data);
      setNetwork("");
      setTarget((prev) =>
        data.chats.some((c) => c.id === prev) ? prev : data.chats[0]?.id || "",
      );
    } catch (e) {
      if (seq === version.current) setNetwork(message(e));
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10000);
    return () => {
      clearInterval(timer);
      version.current++;
    };
  }, []);
  async function change(method: string, id: string, body?: object) {
    setBusy(true);
    setError("");
    try {
      await api(method, id, body);
      setTab("Rules");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const title = (id: string) =>
    state?.chats.find((c) => c.id === id)?.title || "Chat";
  return (
    <div className="auto-panel" aria-busy={busy}>
      <div className="au-tabs">
        {["Rules", "Create", "Log"].map((t) => (
          <button
            type="button"
            key={t}
            aria-pressed={t === tab}
            onClick={() => {
              setError("");
              setTab(t);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {(network || error) && <div role="alert">{network || error}</div>}
      {!state && !network && <p>Loading…</p>}
      {state &&
        tab === "Create" &&
        (!target ? (
          <p>First send a message in a new chat.</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              void change("POST", "", {
                chat_id: target,
                prompt: fields.get("prompt"),
                remaining: Number(fields.get("count")) || null,
                starts_at: fields.get("start")
                  ? new Date(String(fields.get("start"))).toISOString()
                  : null,
                ends_at: fields.get("end")
                  ? new Date(String(fields.get("end"))).toISOString()
                  : null,
                skip_late: fields.has("skip"),
                ...(chain
                  ? {
                      source_id: fields.get("source"),
                      forward_result: fields.has("forward"),
                    }
                  : { cron: fields.get("cron"), tz: fields.get("tz") }),
              });
            }}
          >
            <label>
              Chat for the task
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                {state.chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              When to run
              <select
                value={Number(chain)}
                onChange={(e) => setChain(e.target.value === "1")}
              >
                <option value="0">On a schedule · cron</option>
                <option value="1">After a successful response in another chat</option>
              </select>
            </label>
            {chain ? (
              <>
                <label>
                  Source chat
                  <select required name="source" key={target} defaultValue="">
                    <option value="" disabled>
                      {state.chats.length > 1
                        ? "Choose a chat"
                        : "A second chat is required"}
                    </option>
                    {state.chats
                      .filter((c) => c.id !== target)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="au-check">
                  <input type="checkbox" name="forward" />
                  Append the response or substitute it for {"{{result}}"} (up to 16,000
                  characters)
                </label>
              </>
            ) : (
              <>
                <div className="au-pair">
                  <label>
                    Cron expression
                    <input
                      required
                      name="cron"
                      defaultValue="0 9 * * 1-5"
                      maxLength={160}
                    />
                  </label>
                  <label>
                    IANA time zone
                    <input
                      required
                      name="tz"
                      list="au-zones"
                      defaultValue={local}
                      maxLength={100}
                    />
                  </label>
                </div>
                <datalist id="au-zones">
                  {["UTC", ...zones].map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
                <small>
                  Minute · hour · day of month · month · day of week (0 and 7 are Sunday).
                  For example, 0 9 * * 1-5 is 09:00 on weekdays.
                </small>
              </>
            )}
            <label>
              Task
              <textarea
                name="prompt"
                required
                rows={3}
                maxLength={16000}
                placeholder="Prepare the morning report…"
              />
            </label>
            <label>
              Period in local time · optional
              <div className="au-pair">
                <input type="datetime-local" name="start" aria-label="Start" />
                <input
                  type="datetime-local"
                  name="end"
                  aria-label="End"
                />
              </div>
            </label>
            {!chain && (
              <label className="au-check">
                <input type="checkbox" name="skip" />
                Skip runs delayed by more than 30 minutes
              </label>
            )}
            <label>
              Total runs
              <input
                name="count"
                type="number"
                min="1"
                max="1000000"
                placeholder="No limit"
              />
            </label>
            <button disabled={busy} className="primary">
              Create rule
            </button>
          </form>
        ))}
      {state && tab === "Rules" && (
        <>
          {!state.rules.length ? (
            <p>
              No rules yet. Tap "Create" to set up a schedule or
              link chats.
            </p>
          ) : (
            <small>All chats · run time on this device ({local})</small>
          )}
          {state.rules.map((r) => (
            <div key={r.id} className="au-item">
              <div className="au-row">
                <b>
                  {r.remaining === 0
                    ? "Completed"
                    : r.paused
                      ? "Paused"
                      : r.next_at
                        ? stamp(r.next_at)
                        : "Waiting for a response"}
                </b>
                {r.cron && !r.paused && r.remaining !== 0 && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Create an extra task without changing the counter or schedule?",
                        )
                      )
                        void change("POST", r.id + "/run");
                    }}
                  >
                    Now
                  </button>
                )}
                {r.remaining !== 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={r.paused ? "Resume" : "Pause"}
                    onClick={() =>
                      void change("PATCH", r.id, { paused: !r.paused })
                    }
                  >
                    {r.paused ? <Play /> : <Pause />}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Delete rule"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Delete this rule? Tasks already created will remain.",
                      )
                    )
                      void change("DELETE", r.id);
                  }}
                >
                  <Trash2 />
                </button>
              </div>
              <small>
                {r.source_id
                  ? title(r.source_id) +
                    (r.forward_result ? " (with response)" : "")
                  : r.cron + " · " + r.tz}{" "}
                → {title(r.chat_id)}
                {r.remaining !== null && ` · Remaining: ${r.remaining}`}
              </small>
              {(r.starts_at || r.ends_at) && (
                <small>
                  {" "}
                  {r.starts_at && "From " + stamp(r.starts_at)}{" "}
                  {r.ends_at && "to " + stamp(r.ends_at)}
                </small>
              )}
              <p>{r.prompt}</p>
            </div>
          ))}
        </>
      )}
      {state && tab === "Log" && (
        <>
          <small>
            {state.runs.length
              ? `Last 100 runs · ${local}`
              : "No runs yet."}
          </small>
          {state.runs.map((r) => (
            <div className="au-item" key={r.job_id}>
              <div className="au-row">
                <b>{status[r.status] || r.status}</b>
                <small>{stamp(r.created_at)}</small>
              </div>
              <small>{title(r.chat_id)}</small>
              <p>{r.prompt}</p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

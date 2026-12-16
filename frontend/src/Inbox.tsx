import { useState, useEffect, useRef } from "react";
import {
  FolderInput,
  ArrowRight,
  FileCheck2,
  RefreshCw,
  PauseCircle,
  Play,
  ScanText,
  Bot,
} from "lucide-react";
import "./Inbox.css";
type Rule = {
  id: string;
  label: string;
  mode: string;
  goal: string;
  lang: string;
  remaining: number;
  stopped: boolean;
  folder: string | null;
  busy: boolean;
  profile: string;
};
type RecordRow = {
  id: string;
  source_name: string;
  output?: string;
  phase?: string;
  status: string;
  error?: string;
  tools: string[];
  created_at: string;
};
type State = {
  compute: boolean;
  profile: string;
  folders: { id: string; name: string; count: number }[];
  rules: Rule[];
  runs: RecordRow[];
};
const status: Record<string, string> = {
  queued: "Queued",
  running: "Processing",
  done: "Done",
  cancelled: "Cancelled",
  failed: "Error",
};
const active = (r: Rule) =>
  !!r.folder && !r.stopped && (r.remaining > 0 || r.busy);
const mode = (s: string) =>
  s === "local"
    ? "Text extraction"
    : s === "csv"
      ? "CSV summary · Linux"
      : "Model analysis";
export default function Inbox({
  chatId,
  open,
}: {
  chatId: string;
  open: () => void;
}) {
  const url = "/api/inbox/" + encodeURIComponent(chatId);
  const [state, set] = useState<State>(),
    [folder, choose] = useState(""),
    [limit, cap] = useState(1),
    [lang, setLang] = useState("mixed"),
    [engine, change] = useState("local"),
    [goal, write] = useState(
      "Write a brief summary; list dates, amounts, and actions. Mark unknown data explicitly.",
    ),
    [error, fail] = useState(""),
    [busy, lock] = useState(false),
    [approved, consent] = useState("");
  const agent = engine === "agent",
    csv = engine === "csv";
  const seq = useRef(0);
  const available =
    state?.folders.filter(
      (f) => !state.rules.some((r) => r.folder === f.id && active(r)),
    ) || [];
  const current = available.find((f) => f.id === folder);
  const signature = JSON.stringify([
    current?.id,
    current?.count,
    state?.profile,
    goal,
    limit,
    lang,
  ]);
  async function refresh() {
    const id = ++seq.current;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw Error();
      const body = await res.json();
      if (id === seq.current) set(body);
    } catch {
      if (id === seq.current)
        fail("Could not refresh the data. Check your connection.");
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 6000);
    return () => {
      seq.current++;
      clearInterval(timer);
    };
  }, [url]);
  async function save(stop?: Rule) {
    if (busy || !state) return;
    if (
      stop &&
      !confirm(
        "Stop the rule and cancel its active jobs? Data already sent cannot be recalled.",
      )
    )
      return;
    fail("");
    lock(true);
    try {
      const res = await fetch(url + (stop ? "/" + stop.id : ""), {
        method: stop ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: stop
          ? undefined
          : JSON.stringify({
              folder,
              lang,
              limit,
              mode: engine,
              profile: agent ? state.profile : "",
              goal: agent ? goal : "",
              consent: agent && approved === signature,
            }),
      });
      if (!res.ok) throw Error((await res.json()).detail);
      choose("");
      consent("");
      await refresh();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Please try again.");
    } finally {
      lock(false);
    }
  }
  return (
    <div className="inb">
      <section>
        <div className="inbFlow">
          <span>
            <FolderInput /> Folder
          </span>
          <ArrowRight />
          <span>
            {agent ? <Bot /> : <ScanText />}
            {agent ? "Analysis" : csv ? "Linux" : "Text"}
          </span>
          <ArrowRight />
          <span>
            <FileCheck2 />
            {agent ? "MD" : "TXT"}
          </span>
        </div>
        <h3>Folder rule</h3>
        <p>
          The server takes one document at a time, even if the phone is off. First
          the ones already added, then new or changed ones. The result is saved outside
          the folder; the source stays in place.
        </p>
        {!state ? (
          <p>Reading settings…</p>
        ) : !available.length ? (
          <button className="primary" onClick={open}>
            Create a folder in "Files"
          </button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy}>
              <label>
                Where to take documents from
                <select
                  required
                  value={current?.id || ""}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">Select a folder</option>
                  {available.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.name} · {f.count} items
                    </option>
                  ))}
                </select>
              </label>
              <div className="inbPair">
                <label>
                  Scan language
                  <select
                    disabled={csv}
                    value={lang}
                    onChange={(e) => setLang(e.target.value)}
                  >
                    <option value="mixed">RU + UK + EN</option>
                    <option value="ru">Russian</option>
                    <option value="uk">Ukrainian</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label>
                  Attempt limit
                  <select value={limit} onChange={(e) => cap(+e.target.value)}>
                    {[1, 2, 3, 5, 10].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              {csv ? (
                <small>
                  CSV only, up to 64 KiB: header, 2–64 columns, up to 2,000 rows.
                  The delimiter is a comma, semicolon, or tab. For
                  numeric columns: sum, mean, minimum, maximum. Other
                  files are skipped.
                </small>
              ) : (
                <small>
                  PDF: OCR of the first 5 pages. For other documents, up to 100
                  000 characters from the preview. Errors and cancellations also consume
                  an attempt.
                </small>
              )}
              <div className="inbPair inbModes">
                {["local", "agent", "csv"].map((a) => (
                  <button
                    type="button"
                    key={String(a)}
                    aria-pressed={a === engine}
                    onClick={() => {
                      change(a);
                      consent("");
                    }}
                  >
                    {a === "agent"
                      ? "With a model"
                      : a === "csv"
                        ? "CSV · Linux"
                        : "Without AI"}
                  </button>
                ))}
              </div>
              {agent ? (
                <>
                  <label>
                    Task for each file
                    <textarea
                      value={goal}
                      required
                      maxLength={1600}
                      rows={4}
                      onChange={(e) => write(e.target.value)}
                    />
                  </label>
                  <label className="inbConsent">
                    <input
                      type="checkbox"
                      checked={signature === approved}
                      onChange={(e) =>
                        consent(e.target.checked ? signature : "")
                      }
                      required
                    />
                    <span>
                      I allow sending up to 16,000 characters from each document in
                      this folder, including future ones, to{" "}
                      {state.profile.split(" · ").slice(0, 2).join(" · ")}. Up to{" "}
                      {limit * 4} requests; charges may apply. Without chat history or
                      memory.
                    </span>
                  </label>
                </>
              ) : csv ? (
                <small>
                  {state.compute
                    ? "A fixed Python program, without a model or network. A working runner is required."
                    : "Compute is disabled. A compute profile with gVisor is required."}
                </small>
              ) : (
                <small>
                  Only your server. No model requests, terminal access,
                  or external sites.
                </small>
              )}
              <button
                className="primary"
                disabled={
                  !current ||
                  (csv && !state.compute) ||
                  (agent && (!goal.trim() || signature !== approved))
                }
              >
                <Play />
                Enable rule
              </button>
            </fieldset>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      <section>
        <div className="inbTitle">
          <h3>Monitoring</h3>
          <button
            onClick={() => {
              fail("");
              void refresh();
            }}
            aria-label="Refresh autopilot"
          >
            <RefreshCw />
          </button>
        </div>
        {!state?.rules.some(active) && <p>No active rules.</p>}
        {state?.rules.filter(active).map((r) => (
          <div className="inbRow" key={r.id}>
            <strong>
              {state.folders.find((f) => f.id === r.folder)?.name || r.label}
            </strong>
            <small>
              {mode(r.mode)} · {r.lang} · {r.remaining} left
            </small>
            {r.goal && <p>{r.goal}</p>}
            {r.mode === "agent" && r.profile !== state.profile && (
              <p role="alert">
                Profile changed. Stop the rule and create it again.
              </p>
            )}
            <button disabled={busy} onClick={() => save(r)}>
              <PauseCircle />
              Stop
            </button>
          </div>
        ))}
        <h3>Recent runs</h3>
        {state?.runs.length === 0 && (
          <p>Results, tool calls, and errors will appear here.</p>
        )}
        {state?.runs.map((r) => (
          <div className="inbRow" key={r.id}>
            <small>
              {new Date(r.created_at).toLocaleString("en-US")} ·{" "}
              {r.phase || status[r.status]}
            </small>
            <strong>{r.source_name}</strong>
            {!!r.tools.length && (
              <small>Tools: {r.tools.join(", ")}</small>
            )}
            {r.output && (
              <button onClick={open}>
                <FileCheck2 />
                {r.output}
              </button>
            )}
            {r.error && <p role="alert">{r.error}</p>}
          </div>
        ))}
        {state?.rules.some((r) => !active(r)) && (
          <details>
            <summary>Completed rules</summary>
            {state.rules
              .filter((r) => !active(r))
              .map((r) => (
                <p key={r.id}>
                  {r.label} · {mode(r.mode)} ·{" "}
                  {r.stopped
                    ? "stopped"
                    : !r.folder
                      ? "no folder"
                      : "limit exhausted"}
                </p>
              ))}
          </details>
        )}
      </section>
    </div>
  );
}

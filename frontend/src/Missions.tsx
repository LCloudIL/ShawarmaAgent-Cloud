import {
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FileText,
  Globe,
  LockKeyhole,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import Watch from "./Watch";
import "./Missions.css";

const labels = {
  planning: "Drafting the plan",
  review: "Under review",
  running: "Running",
  tool_review: "Permission needed",
  tool_running: "Tool running",
  paused: "Paused",
  failed: "Error",
  done: "Done",
  cancelled: "Stopped",
};
const toolNames = { linux: "Linux", browser: "Public browser" };
type Tool = keyof typeof toolNames;
type Capabilities = Record<Tool, boolean> & { hosts: string[] };
type Proposal = { id: string; expires_at: string } & (
  | {
      tool: "linux";
      language: "sh" | "python" | "js";
      code: string;
      inputs?: string[];
      outputs?: string[];
    }
  | {
      tool: "browser";
      url: string;
      steps?: { action: string; selector: string; value: string }[];
    }
);
type Run = { tool: Tool; id: string; step: number; status: string };
type Mission = {
  id: string;
  goal: string;
  status: keyof typeof labels;
  created_at: string;
  steps: string[];
  results: string[];
  calls: number;
  error: string;
  profile: string;
  output: string;
  revision: number;
  documents: string[];
  adjusted: boolean;
  tools: Tool[];
  proposal: Proposal | null;
  runs: Run[];
};
type Source = { id: string; name: string };
type State = {
  profile: string;
  files: Source[];
  missions: Mission[];
  capabilities: Capabilities;
};
type Draft = { revision: number; steps: string[]; feedback: string };
type Decision =
  | { action: "allow"; proposal_id: string; consent: true; guide?: boolean }
  | { action: "deny"; proposal_id: string };
type Action =
  "approve" | "pause" | "resume" | "cancel" | "retry" | "adjust" | Decision;
const terminal = (m: Mission) =>
  m.status === "done" || m.status === "cancelled";
const enc = encodeURIComponent;
const stamp = (s: string) =>
  new Date(s).toLocaleString("en-US", {
    dateStyle: "short",
    timeStyle: "short",
  });

type MissionProps = { chatId: string; initial?: string; created?: () => void };
export default function Missions({ chatId, initial, created }: MissionProps) {
  return chatId ? (
    <Panel key={chatId} chatId={chatId} initial={initial} created={created} />
  ) : (
    <p>First create a chat in Studio.</p>
  );
}

function Panel({ chatId, initial, created }: MissionProps) {
  const url = "/api/missions/" + enc(chatId);
  const [state, setState] = useState<State>();
  const [selected, select] = useState<string | undefined>(
    initial ? "" : undefined,
  );
  const [goal, setGoal] = useState(initial?.trim() || "");
  const [sources, setSources] = useState<Source[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [consent, consentTo] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async () => {
    if (!mounted.current || reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const data: State = await response.json();
      if (controller !== reading.current) return;
      setState(data);
      select(
        (prev) => prev ?? data.missions.find((m) => !terminal(m))?.id ?? "",
      );
      consentTo((prev) => (prev === data.profile ? prev : ""));
      setOffline(false);
    } catch {
      if (controller === reading.current) setOffline(true);
    } finally {
      window.clearTimeout(timeout);
      if (controller === reading.current) reading.current = null;
    }
  }, [url]);
  const live = state?.missions.some((m) =>
    ["planning", "running", "tool_review", "tool_running"].includes(m.status),
  );
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      reading.current?.abort();
      reading.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    const poll = () => {
      if (!document.hidden && !sending.current) void refresh();
    };
    const timer = window.setInterval(poll, live ? 2000 : 10000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [live, refresh]);
  useEffect(() => {
    if (error || offline) alert.current?.focus();
  }, [error, offline]);

  const m = state?.missions.find((item) => item.id === selected);
  const draft = m && drafts[m.id];
  const unavailable = tools.some((tool) => !state?.capabilities?.[tool]);
  const missing = sources.some(
    (f) => !state?.files.some((s) => s.id === f.id && s.name === f.name),
  );
  function edit(id: string, next?: Draft) {
    setDrafts((prev) => {
      const copy = { ...prev };
      if (next) copy[id] = next;
      else delete copy[id];
      return copy;
    });
  }
  async function post(action?: Action) {
    if (!state || sending.current || (action && !m)) return;
    const body =
      action && m
        ? {
            revision: m.revision,
            ...(typeof action === "string" ? { action } : action),
            steps: action === "approve" ? (draft?.steps ?? m.steps) : undefined,
            feedback: action === "adjust" ? draft?.feedback.trim() : undefined,
          }
        : {
            goal: goal.trim(),
            tools: state.capabilities ? tools : undefined,
            files: sources.map((s) => s.id),
            profile: state.profile,
            consent: true,
          };
    sending.current = true;
    reading.current?.abort();
    reading.current = null;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url + (action && m ? "/" + enc(m.id) : ""), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const detail = typeof data?.detail === "string" ? data.detail : "";
        setError(
          response.status === 409
            ? `Version conflict. Check the state before retrying. ${detail}`
            : detail || `Server rejected the request (${response.status}).`,
        );
        if (!action) consentTo("");
      } else if (action && m) {
        edit(m.id);
        bar.current?.scrollIntoView({ block: "nearest" });
      } else {
        const data = await response.json();
        if (!data.id) throw Error();
        select(data.id);
        if (initial) created?.();
        bar.current?.scrollIntoView({ block: "nearest" });
        setGoal("");
        setSources([]);
        setTools([]);
        consentTo("");
      }
    } catch {
      setError(
        "Failed to approve the action. Check the mission list before retrying.",
      );
    } finally {
      await refresh();
      sending.current = false;
      setBusy(false);
    }
  }
  function switchTo(id: string) {
    select(id);
    setError("");
  }
  function toggle(file: Source, checked: boolean) {
    consentTo("");
    setSources(
      checked ? [...sources, file] : sources.filter((s) => s.id !== file.id),
    );
  }
  return (
    <div className="msn" data-testid="missions">
      <div className="msnBar" ref={bar}>
        <select
          aria-label="Missions"
          data-testid="mission-select"
          value={selected ?? ""}
          disabled={busy}
          onChange={(e) => switchTo(e.target.value)}
        >
          <option value="">New mission</option>
          {selected && !m && (
            <option value={selected}>Mission unavailable</option>
          )}
          {state?.missions.map((item) => (
            <option key={item.id} value={item.id}>
              {labels[item.status]} · {item.goal.slice(0, 70)} ·{" "}
              {stamp(item.created_at)}
            </option>
          ))}
        </select>
        {selected && (
          <button
            aria-label="New mission"
            title="New mission"
            disabled={busy}
            onClick={() => switchTo("")}
          >
            <Plus />
          </button>
        )}
        <button
          aria-label="Refresh missions"
          title="Refresh missions"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw />
        </button>
      </div>
      {(error || offline) && (
        <div tabIndex={-1} role="alert" ref={alert}>
          {error}{" "}
          {offline &&
            "No connection to the server. Data may be stale. Click “Refresh missions”."}
        </div>
      )}
      {!state ? (
        !offline && <p>Loading missions…</p>
      ) : selected ? (
        m ? (
          <MissionView
            key={m.id}
            mission={m}
            chatId={chatId}
            files={state.files}
            capabilities={state.capabilities}
            offline={offline}
            draft={draft}
            edit={(next) => edit(m.id, next)}
            busy={busy}
            post={post}
          />
        ) : (
          <p>
            {busy
              ? "Loading mission…"
              : "The mission is not in the list. Refresh the data or choose another mission."}
          </p>
        )
      ) : (
        <fieldset disabled={busy}>
          <label className="msnGoal">
            Mission goal
            <textarea
              rows={3}
              maxLength={4000}
              data-testid="mission-goal"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="For example, compare the offers and make a table with recommendations"
            />
          </label>
          <div className="msnLine">
            <small>
              {tools.length
                ? "Tools on request"
                : "Text only, no tools"}
            </small>
            <small>{goal.length} / 4000</small>
          </div>
          <div className="msnCard">
            <div className="msnLine">
              <span>
                <FileText /> Documents · read-only
              </span>
              <b>{sources.length} / 3</b>
            </div>
            {state.files.length ? (
              <div className="msnFiles">
                {state.files.map((file) => {
                  const checked = sources.some(
                    (f) => f.id === file.id && f.name === file.name,
                  );
                  return (
                    <label key={file.id}>
                      <input
                        type="checkbox"
                        data-testid="mission-file"
                        checked={checked}
                        disabled={!checked && (sources.length >= 3 || missing)}
                        onChange={(e) => toggle(file, e.target.checked)}
                      />
                      {file.name}
                    </label>
                  );
                })}
              </div>
            ) : (
              <small>
                Documents are optional. You can add them in the “Files” section.
              </small>
            )}
            {missing && (
              <button
                onClick={() => {
                  setSources([]);
                  consentTo("");
                }}
              >
                The list has changed. Reset selection
              </button>
            )}
          </div>
          {state.capabilities && (
            <div
              className="msnCard"
              role="group"
              aria-label="Mission tools"
            >
              <div className="msnLine">
                <strong>Tools</strong>
                <small>Optional</small>
              </div>
              <div className="msnOptions">
                {(["linux", "browser"] as const).map((tool) => {
                  const checked = tools.includes(tool);
                  const enabled = state.capabilities[tool];
                  return (
                    <label key={tool}>
                      <input
                        type="checkbox"
                        data-testid={
                          tool === "linux" ? "mission-linux" : "mission-browser"
                        }
                        checked={checked}
                        disabled={!enabled && !checked}
                        onChange={() => {
                          consentTo("");
                          setTools(
                            checked
                              ? tools.filter((t) => t !== tool)
                              : [...tools, tool],
                          );
                        }}
                      />
                      <span>
                        {tool === "linux" ? <Terminal /> : <Globe />}
                        {toolNames[tool]}
                      </span>
                      <small>
                        {!enabled
                          ? "Unavailable on the server"
                          : tool === "linux"
                            ? "Up to 8 seconds, no network or auto-sync."
                            : `Allowed sites: ${state.capabilities.hosts.join(", ") || "none"}.`}
                      </small>
                    </label>
                  );
                })}
              </div>
              {unavailable && (
                <p role="alert">Uncheck the unavailable tool.</p>
              )}
              <small>
                The model will be able to propose an action. You approve each run
                separately.
              </small>
              {!!tools.length && <ToolLimits />}
            </div>
          )}
          <div className="msnCard msnBudget">
            <span>
              <LockKeyhole /> Pin the model: {state.profile || "not selected"}
            </span>
            <p>
              Per mission: 1 request for the plan, up to 6 for steps and at most 1 for
              adjustment. <b>Up to 10 requests in total</b>, including manual
              retries. Cost depends on the provider rate.
            </p>
            <small>
              The first 8,000 characters of preview are taken from each document.
              First a plan will appear for review. After approval, the result
              will be saved in “Files” as a new Markdown document.
            </small>
          </div>
          <label className="msnConsent">
            <input
              data-testid="mission-consent"
              type="checkbox"
              checked={!!consent && consent === state.profile}
              disabled={!state.profile || missing}
              onChange={(e) => consentTo(e.target.checked ? state.profile : "")}
            />
            I allow passing the goal and the text of the selected documents to the model and
            agree to costs within the limit.
          </label>
          <button
            className="primary"
            data-testid="mission-launch"
            disabled={
              !goal.trim() ||
              !consent ||
              consent !== state.profile ||
              unavailable ||
              missing ||
              offline
            }
            onClick={() => void post()}
          >
            <Play />
            {busy ? "Sending…" : "Start mission"}
          </button>
        </fieldset>
      )}
    </div>
  );
}

function ToolLimits() {
  return (
    <small>
      In steps 1–5 you can request one tool each. The last step always
      summarizes without tools.
    </small>
  );
}

function ProposalReview({
  proposal: p,
  capabilities,
  busy,
  offline,
  post,
}: {
  proposal: Proposal;
  capabilities: Capabilities;
  busy: boolean;
  offline: boolean;
  post: (decision: Decision) => Promise<void>;
}) {
  const [consent, setConsent] = useState(false);
  const [guide, setGuide] = useState(false);
  const browser = p.tool === "browser";
  const expiry = Date.parse(p.expires_at);
  const expired = !(expiry > Date.now());
  const enabled = capabilities[p.tool];
  const canAllow = consent && !offline && enabled && !expired;
  function decide(allow: boolean) {
    if (busy || (allow && (!canAllow || Date.now() >= expiry))) return;
    setConsent(false);
    setGuide(false);
    void post(
      allow
        ? {
            action: "allow",
            proposal_id: p.id,
            consent: true,
            ...(browser ? { guide } : {}),
          }
        : { action: "deny", proposal_id: p.id },
    );
  }
  return (
    <section className="msnCard msnProposal" aria-label="Action review">
      <div className="msnLine">
        <span>
          {browser ? <Globe /> : <Terminal />} {toolNames[p.tool]}
        </span>
        <time dateTime={p.expires_at}>
          {expired
            ? "Expired"
            : `Until ${new Date(expiry).toLocaleString("en-US", { dateStyle: "short", timeStyle: "medium" })}`}
        </time>
      </div>
      {browser ? (
        <>
          <small>Initial URL</small>
          <code dir="ltr">{p.url}</code>
          <small>
            Allowed sites: {capabilities.hosts.join(", ") || "none"}
          </small>
          {p.steps?.length ? (
            <ol className="msnBrowserSteps" aria-label="Actions in order">
              {p.steps.map(({ action, selector, value }, index) => (
                <li key={index}>
                  <code dir="ltr">{action}</code>
                  <div>
                    <small>Selector: </small>
                    <code dir="ltr">{selector || '""'}</code>
                  </div>
                  <div>
                    <small>Value: </small>
                    <code dir="ltr">{value || '""'}</code>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <small>Page opening only.</small>
          )}
          <p>
            Check the address and each action. The site will see the requests. Do not
            pass passwords, personal or payment data.
          </p>
        </>
      ) : (
        <>
          <small>Code · {p.language} · up to 8 seconds without network</small>
          <pre dir="ltr" tabIndex={0} aria-label="Proposed code">
            {p.code}
          </pre>
          <div>
            <small>Input files: </small>
            <code dir="ltr">{p.inputs?.join(", ") || "none"}</code>
          </div>
          <div>
            <small>Output files: </small>
            <code dir="ltr">{p.outputs?.join(", ") || "none"}</code>
          </div>
          <p>
            Check the code and file names. Linux will receive only the listed
            read copies, not the whole disk. doc1.txt, doc2.txt… contain
            the first 8,000 characters of the selected documents, step1.txt, step2.txt… —
            the first 6,000 characters of previous results. Auto-sync is
            disabled.
          </p>
        </>
      )}
      <strong>
        On the next request, the model will receive the first 6,000 characters of output.
      </strong>
      {!enabled && <small>The tool is currently unavailable.</small>}
      <fieldset disabled={busy}>
        {browser && (
          <label className="msnConsent">
            <input
              type="checkbox"
              data-testid="mission-guide"
              checked={guide}
              disabled={!enabled || expired || offline}
              onChange={(e) => setGuide(e.target.checked)}
            />
            Start paused. Open “Watch browser” and return control
            to the agent within 90 seconds.
          </label>
        )}
        <label className="msnConsent">
          <input
            type="checkbox"
            data-testid="mission-action-consent"
            checked={consent}
            disabled={!enabled || expired || offline}
            onChange={(e) => setConsent(e.target.checked)}
          />
          Action reviewed. I allow one run and passing the output to the model.
        </label>
        <div className="msnActions">
          <button
            className="primary"
            data-testid="mission-allow"
            disabled={!canAllow}
            onClick={() => decide(true)}
          >
            <Check /> Allow once
          </button>
          <button data-testid="mission-deny" onClick={() => decide(false)}>
            Decline
          </button>
        </div>
        <small>
          If declined, the mission will pause without running the tool.
        </small>
      </fieldset>
    </section>
  );
}

const runLabels: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Stopped",
};
// React bubbles the nested dialog's cancel event through the portal to Studio.
const watchBoundary = { onCancel: (e: SyntheticEvent) => e.stopPropagation() };
function MissionRuns({ runs }: { runs: Run[] }) {
  const [watch, setWatch] = useState("");
  return (
    <section className="msnCard" aria-label="Tool runs">
      <strong>Tool runs</strong>
      {runs
        .slice()
        .reverse()
        .map((run) => (
          <div className="msnLine msnRun" key={run.id}>
            <div>
              <span>
                Step {run.step} · {toolNames[run.tool]}
              </span>
              <small>{runLabels[run.status] ?? run.status}</small>
            </div>
            {run.tool === "browser" && (
              <button
                className="msnWatch"
                data-testid="mission-watch"
                aria-haspopup="dialog"
                onClick={() => setWatch(run.id)}
              >
                <MonitorPlay /> Watch browser
              </button>
            )}
          </div>
        ))}
      {runs.some((r) => r.tool === "linux") && (
        <small>
          Find Linux code, output and files in “Lab → Log” of this chat.
          Auto-sync is disabled.
        </small>
      )}
      {watch &&
        createPortal(
          <div {...watchBoundary}>
            <Watch id={watch} close={() => setWatch("")} />
          </div>,
          document.body,
        )}
    </section>
  );
}

function MissionView({
  mission: m,
  files,
  capabilities,
  offline,
  chatId,
  draft,
  edit,
  busy,
  post,
}: {
  mission: Mission;
  files: Source[];
  capabilities: Capabilities;
  offline: boolean;
  chatId: string;
  draft?: Draft;
  edit: (next?: Draft) => void;
  busy: boolean;
  post: (action: Action) => Promise<void>;
}) {
  const [stop, confirmStop] = useState(false);
  const { status, results, tools = [], runs = [], proposal } = m;
  const completed = results.length;
  const review = status === "review";
  const stale = !!draft && draft.revision !== m.revision;
  const steps = draft && !stale && review ? draft.steps : m.steps;
  const feedback = draft && !stale ? draft.feedback : "";
  const exhausted = m.calls >= 10;
  const invalid =
    steps.length <= completed ||
    steps.length > 6 ||
    steps.some((s) => !s.trim() || s.length > 800);
  const dirty =
    (review && steps.some((s, i) => s !== m.steps[i])) ||
    steps.length !== m.steps.length;
  const namedFiles = files.filter((f) => f.name === m.output);
  const output =
    files.find((f) => f.id === m.output) ??
    (namedFiles.length === 1 ? namedFiles[0] : undefined);
  const current = steps[completed];
  function change(next: string[], note = feedback) {
    edit({ revision: m.revision, steps: next, feedback: note });
  }
  function move(index: number, by: number) {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    change(next);
  }
  return (
    <div className="msnView" data-status={status}>
      <div className="msnLine">
        <b role="status" data-testid="mission-status">
          {labels[status]}
        </b>
        <small>{stamp(m.created_at)}</small>
      </div>
      <div className="msnTitle">{m.goal}</div>
      <div className="msnLine">
        <span>
          <LockKeyhole />
          {m.profile}
        </span>
        <small>Requests: {m.calls} / 10</small>
      </div>
      {!!m.documents.length && (
        <small>
          Read-only:{" "}
          {m.documents
            .map((d, i) => {
              const name = files.find((f) => f.id === d)?.name ?? d;
              return tools.includes("linux")
                ? `doc${i + 1}.txt — ${name}`
                : name;
            })
            .join(", ")}
        </small>
      )}
      {!!tools.length && (
        <small>On request: {tools.map((t) => toolNames[t]).join(", ")}</small>
      )}
      {steps.length > 0 && (
        <div className="msnProgress">
          <div className="msnLine">
            <span>{review ? "Review the plan" : "Completed"}</span>
            <span>
              {completed} of {steps.length}
            </span>
          </div>
          <progress
            aria-label="Steps completed"
            value={completed}
            max={steps.length}
          />
          {current &&
            [
              "paused",
              "running",
              "failed",
              "tool_review",
              "tool_running",
            ].includes(status) && (
              <p data-testid="mission-current">
                Step {completed + 1} · {current}
              </p>
            )}
        </div>
      )}
      {status === "planning" && (
        <p>Waiting for the plan from the model. Steps will start only after approval.</p>
      )}
      {m.error && <div role="alert">{m.error}</div>}
      {exhausted && !terminal(m) && <p>All 10 requests have been used.</p>}
      {m.output && (
        <div className="msnCard msnOutput" data-testid="mission-output">
          <span>
            <FileText />
            Saved in “Files”
          </span>
          {output ? (
            <a
              download
              href={`/api/spaces/chats/${enc(chatId)}/files/${enc(output.id)}?download=true`}
            >
              <Download />
              {output.name}
            </a>
          ) : (
            m.output
          )}
        </div>
      )}
      {stale && (
        <div className="msnCard" role="alert">
          The mission has changed. The current plan is below. Copy the edits you need
          before resetting.
          <details>
            <summary>Your draft</summary>
            <div className="msnText">
              {draft.steps.join("\n\n")} {draft.feedback}
            </div>
          </details>
          <button disabled={busy} onClick={() => edit()}>
            Reset draft
          </button>
        </div>
      )}
      {!terminal(m) && (
        <fieldset disabled={busy}>
          <div className="msnActions">
            {status === "running" && (
              <button
                className="primary"
                data-testid="mission-pause"
                onClick={() => void post("pause")}
              >
                <Pause />
                Pause
              </button>
            )}
            {status === "paused" && (
              <button
                className="primary"
                data-testid="mission-resume"
                disabled={exhausted || stale}
                onClick={() => void post("resume")}
              >
                <Play />
                Resume
              </button>
            )}
            {status === "failed" && (
              <button
                className="primary"
                data-testid="mission-retry"
                disabled={exhausted || stale}
                onClick={() => void post("retry")}
              >
                <RotateCcw />
                Retry
              </button>
            )}
            {!stop && (
              <button
                className="msnStop"
                data-testid="mission-cancel"
                onClick={() => confirmStop(true)}
              >
                <Square />
                Stop
              </button>
            )}
          </div>
          {stop && (
            <div className="msnCard">
              Stop the mission with no way to resume? Requests already sent
              may be paid.
              <div className="msnActions">
                <button
                  className="msnStop"
                  data-testid="mission-confirm"
                  onClick={() => {
                    confirmStop(false);
                    void post("cancel");
                  }}
                >
                  Yes, stop
                </button>
                <button onClick={() => confirmStop(false)}>Back</button>
              </div>
            </div>
          )}
          {status === "running" && (
            <small>
              Pausing will cancel the pending step or discard its response. A request already
              sent may be paid.
            </small>
          )}
          {status === "paused" && (
            <small>
              {tools.length
                ? "On resume, the model will receive a new request for the unfinished step. Running a tool will require new permission."
                : "Resuming will rerun the unfinished step."}
            </small>
          )}
          {status === "failed" && !!tools.length && (
            <small>
              Retrying a step is a new request to the model. The tool will not run again
              without separate permission.
            </small>
          )}
        </fieldset>
      )}
      {status === "tool_review" && proposal && (
        <ProposalReview
          key={`${m.revision}:${proposal.id}`}
          proposal={proposal}
          capabilities={capabilities}
          offline={offline}
          busy={busy || stop}
          post={post}
        />
      )}
      {!!runs.length && <MissionRuns runs={runs} />}
      {review && (
        <p>
          Edit the plan manually. The last step must prepare the final
          document.
        </p>
      )}
      {review && !!tools.length && <ToolLimits />}
      <ol className="msnSteps" aria-label="Mission steps">
        {steps.map((step, i) => (
          <li
            key={i}
            data-phase={
              i < completed
                ? "done"
                : i === completed && !terminal(m)
                  ? "next"
                  : "pending"
            }
          >
            <span className="msnNum">{i < completed ? <Check /> : i + 1}</span>
            {review && i >= completed && !stale ? (
              <fieldset disabled={busy}>
                <textarea
                  aria-label={`Step ${i + 1}`}
                  data-testid="mission-step"
                  maxLength={800}
                  rows={3}
                  value={step}
                  onChange={(e) =>
                    change(steps.map((s, j) => (i === j ? e.target.value : s)))
                  }
                />
                <div className="msnLine">
                  <small>{step.length} / 800</small>
                  <div className="msnActions">
                    <button
                      aria-label={`Move step ${i + 1} up`}
                      disabled={i === completed}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      aria-label={`Move step ${i + 1} down`}
                      disabled={i === steps.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      aria-label={`Delete step ${i + 1}`}
                      disabled={steps.length === completed + 1}
                      onClick={() => change(steps.filter((_, j) => i !== j))}
                    >
                      <Trash2 />
                    </button>
                  </div>
                </div>
              </fieldset>
            ) : (
              <div>
                {step}
                {i < completed && (
                  <details data-testid="mission-snapshot">
                    <summary>Step {i + 1} snapshot</summary>
                    <div className="msnText">{results[i]}</div>
                  </details>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {review && !stale && (
        <fieldset disabled={busy}>
          <div className="msnLine">
            <button
              data-testid="mission-add"
              disabled={steps.length >= 6}
              onClick={() => change([...steps, ""])}
            >
              <Plus />
              Add step
            </button>
            <small>{steps.length} / 6</small>
          </div>
          {invalid && <small>Fill in each step (1–800 characters).</small>}
          <button
            className="primary"
            data-testid="mission-approve"
            disabled={invalid || exhausted}
            onClick={() => void post("approve")}
          >
            <Check />
            Approve plan
          </button>
        </fieldset>
      )}
      {m.adjusted ? (
        <small>Model adjustment used.</small>
      ) : (
        !stale &&
        (review || status === "paused") && (
          <details className="msnCard">
            <summary data-testid="mission-adjust-toggle">
              Adjust with the model · 1 request
            </summary>
            <fieldset disabled={busy || exhausted}>
              <small>
                Once per mission. The model will receive the saved plan and your
                wish. {dirty && "Manual edits will be replaced."}
              </small>
              <textarea
                rows={3}
                data-testid="mission-feedback"
                aria-label="Plan wish"
                value={feedback}
                maxLength={800}
                placeholder="What should change in the remaining steps?"
                onChange={(e) => change(steps, e.target.value)}
              />
              <button
                data-testid="mission-adjust"
                disabled={!feedback.trim()}
                onClick={() => void post("adjust")}
              >
                Adjust plan
              </button>
            </fieldset>
          </details>
        )
      )}
    </div>
  );
}

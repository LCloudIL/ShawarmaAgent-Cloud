import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  MonitorPlay,
  X,
  Hand,
  Play,
  ArrowUp,
  ArrowDown,
  Square,
  CornerDownLeft,
  Delete,
  Clock,
  Save,
  Globe,
  Eye,
  EyeOff,
} from "lucide-react";
import "./Watch.css";

type Frame = {
  step: number;
  manual: boolean;
  index: number;
  total: number;
  next: string;
  host: string;
  url?: string;
  current: number;
  tabs: number;
  expires_in?: number;
  cdp?: boolean;
  frame: string;
};

type LiveFrame = {
  frame: string;
  host?: string;
  url?: string;
  tabs?: number;
  current?: number;
  ts?: number;
  cdp?: boolean;
};

type Run = {
  id: string;
  name: string;
  phase: string;
  status: string;
  frame: Frame | null;
  live_frame?: LiveFrame | null;
  waiting: boolean;
  pause: boolean;
  ended: boolean;
  log: string[] | null;
  images: number;
  error: string;
};

const titles: Record<string, string> = {
  point: "Click",
  click: "Tap",
  fill: "Fill a field",
  type: "Keyboard input",
  key: "Key",
  goto: "Go to address",
  select: "Select a value",
  wait: "Wait",
  scroll: "Scroll",
  extract: "Read text",
  snapshot: "Snapshot",
  tab: "Switch tab",
  back: "Back",
  newtab: "New tab",
  extend: "Extend",
  save_session: "Save session",
};

export default function Watch({
  id,
  close,
}: {
  id: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [run, set] = useState<Run>();
  const [busy, lock] = useState(false);
  const [message, notice] = useState("");
  const [typed, setTyped] = useState("");
  const [hideTyped, setHideTyped] = useState(false);
  const [navUrl, setNavUrl] = useState("");
  const [sessionName, setSessionName] = useState("");
  const [sel, pick] = useState("");
  const [value, write] = useState("");
  const [shot, slide] = useState(-1);

  const endpoint = "/api/watch/" + id;
  const f = run?.frame;
  const lf = run?.live_frame;
  const displayFrame = lf?.frame || f?.frame || "";
  const displayUrl = lf?.url || f?.url || (f?.host ? "https://" + f.host + "/" : "");
  const isCdpLive = Boolean(lf?.cdp || f?.cdp);
  const done =
    run?.ended || ["cancelled", "done", "failed"].includes(run?.status || "");
  const manual = Boolean(f?.manual && !done);
  const disabled = !!(busy || run?.waiting || !manual);

  useEffect(() => {
    if (displayUrl && !navUrl) setNavUrl(displayUrl);
  }, [displayUrl]);

  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    let alive = true;
    let fallbackTimer = 0;
    let es: EventSource | null = null;

    async function pollOnce() {
      try {
        const r = await fetch(endpoint, { cache: "no-store" });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (alive) set(data);
        if (alive && !["done", "failed", "cancelled"].includes(data.status) && !data.ended) {
          fallbackTimer = window.setTimeout(pollOnce, 500);
        }
      } catch {
        if (alive) notice("Failed to refresh the frame. Check your connection.");
      }
    }

    try {
      es = new EventSource(endpoint + "/stream");
      es.onmessage = (e) => {
        if (!alive) return;
        const data: Run = JSON.parse(e.data);
        set(data);
        if (data.ended || ["done", "failed", "cancelled"].includes(data.status)) {
          es?.close();
        }
      };
      es.onerror = () => {
        es?.close();
        es = null;
        if (alive) void pollOnce();
      };
    } catch {
      void pollOnce();
    }

    return () => {
      alive = false;
      es?.close();
      clearTimeout(fallbackTimer);
      d.close();
    };
  }, [endpoint]);

  async function command(
    mode: string,
    action?: string,
    val = "",
    selector = "",
  ) {
    if (busy || done || (mode === "manual" && disabled)) return;
    if (mode === "stop" && !confirm("Stop this run?")) return;
    lock(true);
    notice("");
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          step: f?.step,
          next: action ? { action, value: val, selector } : null,
        }),
      });
      if (!r.ok) throw Error((await r.json()).detail || "Check the action");
      set((old) => (old ? { ...old, waiting: true } : old));
      if (action === "save_session") {
        notice("The session (cookies and sign-in) has been encrypted and saved.");
      } else if (action === "extend") {
        notice("Manual control time extended (+5 min).");
      }
    } catch (e) {
      notice(e instanceof Error ? e.message : "Failed to perform the action");
    } finally {
      lock(false);
    }
  }

  function handleCanvasKey(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const special = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    if (special.includes(e.key)) {
      e.preventDefault();
      void command("manual", "key", e.key);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void command("manual", "type", e.key);
    }
  }

  const exit = () => {
    if (
      manual &&
      !confirm(
        "The scenario will stay paused. Close the viewing window?",
      )
    )
      return;
    close();
  };

  const minsLeft =
    typeof f?.expires_in === "number"
      ? `${Math.floor(f.expires_in / 60)}:${String(f.expires_in % 60).padStart(2, "0")}`
      : "";

  return (
    <dialog
      className="watch"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        exit();
      }}
      aria-label="Task browser"
    >
      <div className="ww-top">
        <MonitorPlay />
        <div>
          <strong style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            {run?.name || "Server browser"}
            {!done && isCdpLive && (
              <span className="ww-live-badge" data-testid="watch-live-badge">
                ● LIVE · CDP
              </span>
            )}
          </strong>
          <small>
            {done
              ? run?.status === "cancelled"
                ? "Stopped"
                : run?.error || "Window closed"
              : manual
                ? `You have control${minsLeft ? ` · remaining ${minsLeft}` : ""}`
                : run?.pause
                  ? "Pausing after the current step"
                  : run?.status === "queued"
                    ? "Queued"
                    : run?.phase || "Starting…"}
          </small>
        </div>
        <button aria-label="Close viewing" onClick={exit}>
          <X />
        </button>
      </div>
      <div className="ww-scroll">
        <div className="ww-bar">
          {!done && (
            <>
              {manual ? (
                <button
                  className="primary"
                  disabled={disabled}
                  onClick={() => command("resume")}
                >
                  <Play />
                  Return control to the agent
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={busy || !run || run.pause || run.waiting}
                  onClick={() => command("pause")}
                >
                  <Hand />
                  Take control
                </button>
              )}
              {manual && (
                <button
                  disabled={disabled}
                  title="Extend control time by 5 minutes"
                  onClick={() => command("manual", "extend")}
                  data-testid="watch-extend-btn"
                >
                  <Clock size={15} />
                  +5 min
                </button>
              )}
              <button disabled={busy} onClick={() => command("stop")}>
                <Square />
                Stop
              </button>
            </>
          )}
          {f && (
            <small>
              {lf?.host || f.host} · {f.index}/{f.total} · {titles[f.next] || "Done"}
            </small>
          )}
        </div>

        {manual && f && (
          <div className="ww-url-bar">
            <Globe size={15} />
            <input
              aria-label="Page address"
              value={navUrl}
              placeholder="https://..."
              onChange={(e) => setNavUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && navUrl.trim()) {
                  void command("manual", "goto", navUrl.trim());
                }
              }}
            />
            <button
              disabled={disabled || !navUrl.trim()}
              onClick={() => void command("manual", "goto", navUrl.trim())}
            >
              Go
            </button>
          </div>
        )}

        {!done && displayFrame ? (
          <div
            className={"ww-stage" + (manual ? " focusable" : "")}
            tabIndex={manual ? 0 : -1}
            onKeyDown={handleCanvasKey}
            title={manual ? "Tap to click; on a PC you can type directly from the keyboard" : undefined}
          >
            <img
              alt="Current frame"
              className={disabled ? "" : "ww-touch"}
              src={"data:image/jpeg;base64," + displayFrame}
              onClick={(e) => {
                if (disabled) return;
                e.currentTarget.parentElement?.focus();
                const b = e.currentTarget.getBoundingClientRect();
                void command(
                  "manual",
                  "point",
                  Math.floor(((e.clientX - b.x) * 1366) / b.width) +
                    "," +
                    Math.floor(((e.clientY - b.y) * 840) / b.height),
                );
              }}
            />
          </div>
        ) : done && run?.images ? (
          <>
            <img
              alt="Run snapshot"
              src={
                "/api/pilot/image/" +
                id +
                "/" +
                (shot < 0 ? run.images - 1 : shot)
              }
            />
            <div className="ww-bar">
              {Array.from({ length: run.images }, (_, i) => (
                <button key={i} onClick={() => slide(i)}>
                  Frame {i + 1}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p>
            {done
              ? "No snapshots saved"
              : "Waiting for a live CDP frame… You can request control in advance."}
          </p>
        )}

        {manual && f && (
          <>
            {/* Direct keyboard input into focused element */}
            <div className="ww-kbd-bar" data-testid="watch-direct-kbd">
              <input
                type={hideTyped ? "password" : "text"}
                aria-label="Direct text input into the active field"
                placeholder="Tap a field on the screen and type text / a password…"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && typed) {
                    const txt = typed;
                    setTyped("");
                    void command("manual", "type", txt);
                  }
                }}
              />
              <button
                type="button"
                aria-label={hideTyped ? "Show input" : "Hide input (password)"}
                onClick={() => setHideTyped((v) => !v)}
              >
                {hideTyped ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
              <button
                className="primary"
                disabled={disabled || !typed}
                onClick={() => {
                  const txt = typed;
                  setTyped("");
                  void command("manual", "type", txt);
                }}
              >
                Type
              </button>
              <button disabled={disabled} onClick={() => command("manual", "key", "Enter")} title="Enter">
                <CornerDownLeft size={15} />
              </button>
              <button disabled={disabled} onClick={() => command("manual", "key", "Backspace")} title="Backspace">
                <Delete size={15} />
              </button>
              <button disabled={disabled} onClick={() => command("manual", "key", "Tab")}>
                Tab
              </button>
              <button disabled={disabled} onClick={() => command("manual", "key", "Escape")}>
                Esc
              </button>
            </div>

            <div className="ww-bar">
              <button disabled={disabled} onClick={() => command("manual", "back")}>
                Back
              </button>
              <button aria-label="Up" disabled={disabled} onClick={() => command("manual", "scroll", "-550")}>
                <ArrowUp />
              </button>
              <button aria-label="Down" disabled={disabled} onClick={() => command("manual", "scroll", "550")}>
                <ArrowDown />
              </button>
              <button disabled={disabled} onClick={() => command("manual", "scroll", "0")}>
                Refresh frame
              </button>
              {Array.from({ length: f.tabs }, (_, i) => (
                <button
                  key={i}
                  disabled={disabled || i === f.current}
                  onClick={() => command("manual", "tab", String(i))}
                >
                  Tab {i + 1}
                </button>
              ))}
            </div>

            {/* Save encrypted session cookies on the fly */}
            <div className="ww-bar">
              <input
                aria-label="Session name"
                placeholder={`Save cookies as (${f.host})`}
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
              />
              <button
                disabled={disabled}
                data-testid="watch-save-session-btn"
                onClick={() =>
                  void command("manual", "save_session", sessionName.trim() || f.host)
                }
              >
                <Save size={15} />
                Save session
              </button>
            </div>

            <details style={{ marginTop: 6 }}>
              <summary style={{ fontSize: 13, color: "var(--ios-label-secondary)" }}>
                Precise input by CSS selector
              </summary>
              <div className="ww-bar">
                <input
                  aria-label="CSS selector"
                  placeholder="CSS selector, e.g. #search"
                  value={sel}
                  onChange={(e) => pick(e.target.value)}
                />
                <input
                  aria-label="Text or address"
                  placeholder="Value or new tab address"
                  value={value}
                  onChange={(e) => write(e.target.value)}
                />
                <button disabled={disabled || !sel} onClick={() => command("manual", "click", "", sel)}>
                  Tap
                </button>
                <button disabled={disabled || !sel || !value} onClick={() => command("manual", "fill", value, sel)}>
                  Fill
                </button>
                <button disabled={disabled || !value} onClick={() => command("manual", "newtab", value)}>
                  New tab
                </button>
              </div>
            </details>
          </>
        )}

        {message && <p role="status">{message}</p>}
        {run?.log && run.log.length > 0 && (
          <details className="ww-log">
            <summary>Step log ({run.log.length})</summary>
            <ol>
              {run.log.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </dialog>
  );
}

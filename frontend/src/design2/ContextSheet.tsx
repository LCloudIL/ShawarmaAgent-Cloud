import { useCallback, useEffect, useRef, useState } from "react";
import { api, message } from "./data";
import { Sheet } from "../ui/components";
import { formatTokens } from "./ModelSheet";

/** heuristic_v1, mirrored from backend models_ui.estimate_tokens. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const chars = Array.from(text);
  const n = chars.length;
  let estimate = Math.ceil(n / 3);
  const symbols = chars.filter((ch) => "{}[];=<>\\/_|".includes(ch)).length;
  if (text.includes("```") || symbols * 10 >= n)
    estimate += Math.ceil(n * 0.1);
  return estimate;
}
export const estimateMessage = (text: string) =>
  text ? 4 + estimateTokens(text) : 0;

export const CONTEXT_CAPS: (number | null)[] = [
  null,
  32000,
  64000,
  128000,
  256000,
  512000,
  1000000,
];
export const capLabel = (cap: number | null) =>
  cap === null ? "Auto" : formatTokens(cap);

/** Custom caps are only accepted (forced) inside this range. */
export const CONTEXT_CAP_MIN = 1024;
export const CONTEXT_CAP_MAX = 10_000_000;

/**
 * A cap needs forced mode when it exceeds the known model window, or when
 * the window is unknown (we cannot prove the provider supports the cap).
 */
export const capNeedsForced = (
  cap: number | null,
  contextWindow: number | null | undefined,
) => cap !== null && (contextWindow == null || cap > contextWindow);

/**
 * Parse a custom cap: plain tokens ("150000", "150 000") or a K/M suffix
 * ("150K", "1.5M", "1,5M"). Returns null for anything unparsable or
 * outside CONTEXT_CAP_MIN..CONTEXT_CAP_MAX.
 */
export function parseContextCapInput(raw: string): number | null {
  const text = raw.trim().replace(/[\s_]+/g, "");
  const match = /^(\d+(?:[.,]\d+)?)([kKmM])?$/.exec(text);
  if (!match) return null;
  const [, digits, suffix] = match;
  if (!suffix && /[.,]/.test(digits)) return null;
  const value = Number(digits.replace(",", "."));
  const cap = Math.round(
    value * (suffix ? (suffix.toLowerCase() === "m" ? 1_000_000 : 1000) : 1),
  );
  return cap >= CONTEXT_CAP_MIN && cap <= CONTEXT_CAP_MAX ? cap : null;
}

export const FORCED_WARNING =
  "forced: the provider may reject the request if the model " +
  "does not actually support such a context";

type ContextInfo = {
  chat_id: string;
  model: {
    provider_id: string | null;
    provider_name: string | null;
    model_id: string | null;
    source: string;
    context_window: number | null;
    max_output: number | null;
    supports_reasoning: boolean | null;
  };
  settings: {
    thinking_level: string;
    use_memory: boolean;
    use_history: boolean;
    context_cap: number | null;
    // Optional: older backends omit the forced fields entirely.
    context_cap_forced?: boolean;
    forced_over_window?: boolean;
    sources: Record<string, string>;
    source: string;
  };
  context_cap_forced?: boolean;
  forced_over_window?: boolean;
  executor: { profile_id: string | null; name: string | null; source: string };
  actual: {
    input_tokens: number | null;
    output_tokens: number | null;
    provider: string | null;
    model: string | null;
  } | null;
  estimate: {
    input_tokens: number;
    method: string;
    includes: string[];
    excludes: string[];
    history_jobs: number;
    history_jobs_total: number;
  };
  budget: {
    effective_cap: number | null;
    input_budget: number | null;
    output_reserve: number | null;
    safety_reserve: number | null;
    explicit_cap: boolean;
    context_cap_forced?: boolean;
    forced_over_window?: boolean;
    estimate_percent: number | null;
    actual_percent: number | null;
    over_budget: boolean;
  };
};

const sourceLabel = (s: string) =>
  s === "override"
    ? "this chat"
    : s === "global"
      ? "global settings"
      : s === "auto"
        ? "auto"
        : s === "none"
          ? "ordinary answer"
          : "current behavior";

type Props = {
  chatId: string;
  draft: string;
  refreshKey: string;
  onOpenModel: () => void;
  onOpenDefaults: () => void;
  onChanged: () => void;
};

export default function ContextIndicator({
  chatId,
  draft,
  refreshKey,
  onOpenModel,
  onOpenDefaults,
  onChanged,
}: Props) {
  const [info, setInfo] = useState<ContextInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [custom, setCustom] = useState("");
  const [customForced, setCustomForced] = useState(true);
  const [customErr, setCustomErr] = useState("");
  const owner = useRef(chatId);
  owner.current = chatId;
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!chatId) {
      setInfo(null);
      return;
    }
    const seq = ++requestSeq.current;
    try {
      const data = await api<ContextInfo>(
        "settings/chats/" + encodeURIComponent(chatId) + "/context",
      );
      if (owner.current === chatId && requestSeq.current === seq) {
        setInfo(data);
        setFailed(false);
      }
    } catch {
      // Indicator failure must never break the chat/composer.
      if (owner.current === chatId && requestSeq.current === seq)
        setFailed(true);
    }
  }, [chatId]);

  useEffect(() => {
    setInfo(null);
    setOpen(false);
    setBusy(false);
    setErr("");
    setCustom("");
    setCustomForced(true);
    setCustomErr("");
    void load();
  }, [chatId]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // Gentle poll only while this chat is open and the page is visible.
  useEffect(() => {
    if (!chatId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30000);
    return () => clearInterval(timer);
  }, [chatId, load]);

  if (!chatId) return null;

  const draftTokens = estimateMessage(draft.trim());
  const used = info ? info.estimate.input_tokens + draftTokens : null;
  const cap = info?.budget.effective_cap ?? null;
  // Forced fields may arrive in settings, budget or top level depending on
  // backend version; absence (old backend) simply means "not forced".
  const forced = info
    ? (info.settings.context_cap_forced ??
      info.budget.context_cap_forced ??
      info.context_cap_forced ??
      false)
    : false;
  const forcedOverWindow = info
    ? (info.budget.forced_over_window ??
      info.settings.forced_over_window ??
      info.forced_over_window ??
      (forced &&
        capNeedsForced(
          info.settings.context_cap,
          info.model.context_window,
        )))
    : false;
  const percent =
    used !== null && cap ? Math.round((used * 100) / cap) : null;
  const state =
    percent === null ? "" : percent >= 100 ? " over" : percent >= 80 ? " warn" : "";
  const label = !info
    ? failed
      ? "Context: no data"
      : "Context: loading…"
    : cap
      ? `≈ ${formatTokens(used!)} / ${formatTokens(cap)} · ${percent}%` +
        (forced ? " · forced" : "")
      : `≈ ${formatTokens(used!)} · window unknown` +
        (forced ? " · forced" : "");
  const aria = info
    ? `Context: next request estimate ${used} tokens` +
      (cap
        ? ` of ${cap}, ${percent} percent`
        : ", model window unknown") +
      (forced ? ", limit set as forced" : "") +
      ". Open context options"
    : "Context options";

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    setErr("");
    try {
      const current = await api<any>(
        "settings/chats/" + encodeURIComponent(chatId),
      );
      const values = { ...(current.values || {}), ...patch };
      await api("settings/chats/" + encodeURIComponent(chatId), "PUT", {
        overrides: true,
        values,
      });
      await load();
      onChanged();
      return true;
    } catch (e) {
      setErr(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  // Presets are always available. Above the known window (or when the
  // window is unknown) the cap is saved forced; Auto is explicit 0 with
  // forced cleared, exactly as before plus the new flag.
  const saveCap = (option: number | null) =>
    save({
      context_cap: option ?? 0,
      context_cap_forced:
        option !== null &&
        capNeedsForced(option, info?.model.context_window),
    });
  const parsedCustom = parseContextCapInput(custom);
  // Forced is mandatory for a custom value: above the window / unknown
  // window, and also for any non-preset value (the backend only accepts
  // presets without forced).
  const customNeedsForced =
    parsedCustom !== null &&
    (capNeedsForced(parsedCustom, info?.model.context_window) ||
      !CONTEXT_CAPS.includes(parsedCustom));
  const applyCustom = async () => {
    if (parsedCustom === null) {
      setCustomErr(
        `Enter a token count or a value with K/M, from ${formatTokens(CONTEXT_CAP_MIN)} to ${formatTokens(CONTEXT_CAP_MAX)} (for example 150K).`,
      );
      return;
    }
    setCustomErr("");
    // Custom values apply as forced (see customNeedsForced above).
    if (
      await save({
        context_cap: parsedCustom,
        context_cap_forced: customForced || customNeedsForced,
      })
    )
      setCustom("");
  };
  const reset = async () => {
    setBusy(true);
    setErr("");
    try {
      await api("settings/chats/" + encodeURIComponent(chatId), "PUT", {
        overrides: false,
      });
      await load();
      onChanged();
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(false);
    }
  };

  const circumference = 2 * Math.PI * 8;
  const filled =
    percent === null ? 0 : Math.min(percent, 100) / 100;

  return (
    <>
      <button
        type="button"
        className={"d-ctx" + state + (forced ? " forced" : "")}
        aria-label={aria}
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" className="d-ctx-track" />
          <circle
            cx="10"
            cy="10"
            r="8"
            className="d-ctx-ring"
            strokeDasharray={`${circumference * filled} ${circumference}`}
          />
        </svg>
        <span>{label}</span>
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Chat context"
        backLabel="Chat"
      >
        <div className="d-model d-ctx-sheet">
          {err && <p role="alert">{err}</p>}
          {!info ? (
            <p>{failed ? "Could not load context data." : "Loading…"}</p>
          ) : (
            <>
              <p>
                Next request estimate: ≈{" "}
                {formatTokens(info.estimate.input_tokens + draftTokens)} tokens
                {draftTokens > 0 &&
                  ` (including the draft ≈ ${formatTokens(draftTokens)})`}
                {cap
                  ? ` of ${formatTokens(cap)} (${percent}% of the limit)`
                  : "; model window unknown"}
                . History before counting the draft: {info.estimate.history_jobs} of{" "}
                {info.estimate.history_jobs_total} recent answers; on
                sending, the selection is recalculated with the draft.
              </p>
              <p>
                {info.actual
                  ? info.actual.input_tokens === null
                    ? "Last actual request: input token count unknown."
                    : `Last actual request: ${formatTokens(info.actual.input_tokens)} input tokens (${info.actual.model || "model unknown"}).`
                  : "No actual usage yet."}{" "}
                The estimate does not include memory, documents, or images.
              </p>
              {(info.budget.over_budget ||
                (info.budget.input_budget !== null &&
                  info.budget.explicit_cap &&
                  info.estimate.input_tokens + draftTokens >
                    info.budget.input_budget)) && (
                <p role="alert">
                  The estimate is above the limit budget: history will be trimmed; the current
                  request is not trimmed.
                </p>
              )}
              <h3>Context limit</h3>
              <div className="d-ctx-caps" role="group" aria-label="Context limit">
                {CONTEXT_CAPS.map((option) => {
                  // Every preset stays available, including 1000K above
                  // the model window: it is saved as forced instead of
                  // being disabled.
                  const needsForced = capNeedsForced(
                    option,
                    info.model.context_window,
                  );
                  const selected = info.settings.context_cap === option;
                  return (
                    <button
                      key={String(option)}
                      type="button"
                      disabled={busy}
                      aria-pressed={selected}
                      aria-label={
                        needsForced
                          ? `${capLabel(option)}, ${FORCED_WARNING}`
                          : capLabel(option)
                      }
                      className={selected ? "selected" : ""}
                      onClick={() => void saveCap(option)}
                    >
                      {capLabel(option)}
                      {needsForced && <small>forced</small>}
                    </button>
                  );
                })}
              </div>
              <p>
                {info.model.context_window
                  ? `Model window: ${formatTokens(info.model.context_window)}. Auto is the model maximum; an explicit limit really trims history to the budget. Presets above the window are available and will be saved ${FORCED_WARNING}.`
                  : `Model window unknown: any explicit limit will be saved ${FORCED_WARNING}.`}
              </p>
              {forced && info.settings.context_cap !== null && (
                <p className="d-ctx-warning" role="alert">
                  Current limit {formatTokens(info.settings.context_cap)}{" "}
                  set {FORCED_WARNING}
                  {forcedOverWindow
                    ? info.model.context_window
                      ? ` (above the model window ${formatTokens(info.model.context_window)}).`
                      : " (model window unknown)."
                    : "."}
                </p>
              )}
              <div className="d-ctx-custom">
                <label>
                  Custom value
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="For example 150K or 150000"
                    value={custom}
                    disabled={busy}
                    onChange={(e) => {
                      setCustom(e.target.value);
                      setCustomErr("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void applyCustom();
                    }}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={customForced || customNeedsForced}
                    disabled={busy || customNeedsForced}
                    onChange={(e) => setCustomForced(e.target.checked)}
                  />{" "}
                  Forced
                  {customNeedsForced &&
                    " — required for a custom value, above the window, or with an unknown window"}
                </label>
                {customErr && <p role="alert">{customErr}</p>}
                <button
                  type="button"
                  disabled={busy || !custom.trim()}
                  onClick={() => void applyCustom()}
                >
                  Apply custom value
                </button>
                <p>
                  From {formatTokens(CONTEXT_CAP_MIN)} to{" "}
                  {formatTokens(CONTEXT_CAP_MAX)} tokens; a custom value
                  is applied as forced.
                </p>
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={info.settings.use_history}
                  disabled={busy}
                  onChange={(e) => void save({ use_history: e.target.checked })}
                />{" "}
                Use conversation history
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={info.settings.use_memory}
                  disabled={busy}
                  onChange={(e) => void save({ use_memory: e.target.checked })}
                />{" "}
                Use memory
              </label>
              <h3>Effective settings</h3>
              <dl className="d-ctx-effective">
                <div>
                  <dt>Model</dt>
                  <dd>
                    {info.model.provider_name || "Provider unknown"} ·{" "}
                    {info.model.model_id || "not selected"} (
                    {sourceLabel(info.settings.sources.model)})
                  </dd>
                </div>
                <div>
                  <dt>Reasoning</dt>
                  <dd>
                    {info.settings.thinking_level} (
                    {sourceLabel(info.settings.sources.thinking_level)})
                  </dd>
                </div>
                <div>
                  <dt>Memory</dt>
                  <dd>
                    {info.settings.use_memory ? "on" : "off"} (
                    {sourceLabel(info.settings.sources.use_memory)})
                  </dd>
                </div>
                <div>
                  <dt>History</dt>
                  <dd>
                    {info.settings.use_history ? "on" : "off"} (
                    {sourceLabel(info.settings.sources.use_history)})
                  </dd>
                </div>
                <div>
                  <dt>Context limit</dt>
                  <dd>
                    {capLabel(info.settings.context_cap)}
                    {forced && " · forced"}
                    {forcedOverWindow &&
                      (info.model.context_window
                        ? " · above the model window"
                        : " · model window unknown")}{" "}
                    (
                    {sourceLabel(info.settings.sources.context_cap)}
                    {forced &&
                      info.settings.sources.context_cap_forced &&
                      info.settings.sources.context_cap_forced !==
                        info.settings.sources.context_cap &&
                      `; forced — ${sourceLabel(info.settings.sources.context_cap_forced)}`}
                    )
                  </dd>
                </div>
                <div>
                  <dt>Sub-agents</dt>
                  <dd>
                    {info.executor.name || "ordinary answer"} (
                    {sourceLabel(info.executor.source)})
                  </dd>
                </div>
                <div>
                  <dt>Model metadata</dt>
                  <dd>
                    window{" "}
                    {info.model.context_window
                      ? formatTokens(info.model.context_window)
                      : "unknown"}
                    , max output{" "}
                    {info.model.max_output
                      ? formatTokens(info.model.max_output)
                      : "unknown"}
                    , reasoning{" "}
                    {info.model.supports_reasoning === null
                      ? "unknown"
                      : info.model.supports_reasoning
                        ? "yes"
                        : "no"}
                  </dd>
                </div>
              </dl>
              <button type="button" disabled={busy} onClick={() => void reset()}>
                Reset to inherited
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenModel();
                }}
              >
                Select model
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenDefaults();
                }}
              >
                Global settings
              </button>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}

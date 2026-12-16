import { useEffect, useState } from "react";
import { api, message } from "./data";
import { Sheet } from "../ui/components";
import { formatTokens } from "./ModelSheet";
import {
  CONTEXT_CAPS,
  CONTEXT_CAP_MAX,
  CONTEXT_CAP_MIN,
  FORCED_WARNING,
  capNeedsForced,
  parseContextCapInput,
} from "./ContextSheet";

type Provider = {
  id: string;
  name: string;
  model: string;
  is_default: boolean;
};
type Model = {
  model_id: string;
  name: string;
  context_window?: number | null;
  max_output?: number | null;
  supports_reasoning?: boolean | null;
  is_chat: boolean;
  hidden: boolean;
};
type Pref = {
  provider_id: string | null;
  model_id: string | null;
  thinking_level: string;
  use_memory: boolean;
  use_history: boolean;
  context_window: number | null;
  context_cap: number | null;
  // Older backends omit this; absence means "not forced".
  context_cap_forced: boolean;
};
type Props = {
  open: boolean;
  chatId: string;
  backLabel: string;
  onClose: () => void;
};
const empty: Pref = {
  provider_id: null,
  model_id: null,
  thinking_level: "auto",
  use_memory: true,
  use_history: true,
  context_window: null,
  context_cap: null,
  context_cap_forced: false,
};
const PRESETS = CONTEXT_CAPS.filter((n): n is number => n !== null);
export default function DefaultsSheet({
  open,
  chatId,
  backLabel,
  onClose,
}: Props) {
  const [providers, P] = useState<Provider[]>([]),
    [models, M] = useState<Model[]>([]),
    [global, G] = useState<Pref>(empty),
    [local, L] = useState<Pref>(empty),
    [over, O] = useState(false),
    [err, E] = useState(""),
    [busy, B] = useState(false),
    [custom, setCustom] = useState(""),
    [customErr, setCustomErr] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    E("");
    setCustom("");
    setCustomErr("");
    Promise.all([
      api<any>("providers"),
      api<any>("settings/chat-defaults"),
      chatId
        ? api<any>("settings/chats/" + encodeURIComponent(chatId))
        : Promise.resolve(null),
    ])
      .then(async ([p, g, c]) => {
        if (!live) return;
        P(Array.isArray(p) ? p : p.items || []);
        G({ ...empty, ...g });
        O(!!c?.overrides);
        L({ ...empty, ...g, ...c?.values });
        const sel = c?.values || g;
        const pr = (Array.isArray(p) ? p : p.items || []).find(
          (v: Provider) => v.id === sel.provider_id,
        );
        if (pr) {
          const x = await api<any>(
            "providers/" + encodeURIComponent(pr.id) + "/models",
          );
          if (live)
            M((x.items || []).filter((m: Model) => m.is_chat && !m.hidden));
        }
      })
      .catch((e) => live && E(message(e)));
    return () => {
      live = false;
    };
  }, [open, chatId]);
  useEffect(() => {
    const selected = over ? local : global;
    const pr = providers.find((p) => p.id === selected.provider_id);
    if (!open || !pr) {
      M([]);
      return;
    }
    let live = true;
    api<any>("providers/" + encodeURIComponent(pr.id) + "/models")
      .then(
        (x) =>
          live &&
          M((x.items || []).filter((m: Model) => m.is_chat && !m.hidden)),
      )
      .catch((e) => live && E(message(e)));
    return () => {
      live = false;
    };
  }, [open, over, global.provider_id, local.provider_id, providers]);
  // Without a chat there is only the global scope, whatever `over` says.
  const scoped = over && !!chatId;
  const value = scoped ? local : global;
  const choose = (patch: Partial<Pref>) =>
    scoped ? L({ ...local, ...patch }) : G({ ...global, ...patch });
  // Window of the currently selected model; not in the loaded list (or no
  // explicit model) means unknown, which forces caps (see capNeedsForced).
  const selectedModel = models.find((m) => m.model_id === value.model_id);
  const modelWindow = selectedModel?.context_window ?? null;
  const cap = value.context_cap || null;
  const needsForced = capNeedsForced(cap, modelWindow);
  // A non-preset (custom) cap is only accepted forced, whatever the window.
  const forcedRequired =
    needsForced || (cap !== null && !PRESETS.includes(cap));
  // Derived, not stored: if the model list loads later and the cap fits
  // the real window, a merely-unknown window stops forcing it.
  const effectiveForced =
    cap !== null && (value.context_cap_forced || forcedRequired);
  const save = async () => {
    B(true);
    E("");
    try {
      if (scoped)
        await api("settings/chats/" + encodeURIComponent(chatId), "PUT", {
          overrides: true,
          // 0 = explicit Auto for this chat (blocks a global cap).
          values: {
            ...local,
            context_cap: local.context_cap ?? 0,
            context_cap_forced: effectiveForced,
          },
        });
      else
        await api("settings/chat-defaults", "PUT", {
          ...global,
          context_cap: global.context_cap || null,
          context_cap_forced: effectiveForced,
        });
      onClose();
    } catch (e) {
      E(message(e));
    } finally {
      B(false);
    }
  };
  const applyCustom = () => {
    const parsed = parseContextCapInput(custom);
    if (parsed === null) {
      setCustomErr(
        `Enter a token count or a value with K/M, from ${formatTokens(CONTEXT_CAP_MIN)} to ${formatTokens(CONTEXT_CAP_MAX)} (e.g. 150K).`,
      );
      return;
    }
    setCustomErr("");
    setCustom("");
    // Custom values apply as forced (the backend only accepts presets
    // without forced).
    choose({ context_cap: parsed, context_cap_forced: true });
  };
  const switchScope = (override: boolean) => {
    O(override);
    setCustom("");
    setCustomErr("");
    if (!override) L({ ...global });
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Model and chat settings"
      backLabel={backLabel}
    >
      <div className="d-model d-ctx-defaults">
        {err && <p role="alert">{err}</p>}
        {chatId ? (
          <div
            className="d-ctx-scope"
            role="radiogroup"
            aria-label="Settings scope"
          >
            <label>
              <input
                type="radio"
                name="defaults-scope"
                checked={!scoped}
                onChange={() => switchScope(false)}
              />{" "}
              Globally (all chats)
            </label>
            <label>
              <input
                type="radio"
                name="defaults-scope"
                checked={scoped}
                onChange={() => switchScope(true)}
              />{" "}
              This chat (override)
            </label>
          </div>
        ) : null}
        <p>
          {scoped
            ? "This chat (override): the values below override the global settings for this chat only."
            : chatId
              ? "Globally (all chats): the shared values apply to new chats; saved overrides of existing chats are not overwritten."
              : "These are the global settings: they apply to all chats (new chats and chats without their own override)."}
        </p>
        <label>
          Provider
          <select
            value={value.provider_id || ""}
            onChange={(e) => {
              const p = providers.find((x) => x.id === e.target.value);
              choose({
                provider_id: e.target.value || null,
                model_id: p?.model || null,
              });
            }}
          >
            <option value="">System default</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model
          <select
            value={value.model_id || ""}
            onChange={(e) => choose({ model_id: e.target.value || null })}
          >
            <option value="">Provider default</option>
            {models.map((m) => (
              <option key={m.model_id} value={m.model_id}>
                {m.name || m.model_id}
                {m.context_window
                  ? ` · ${formatTokens(m.context_window)}`
                  : " · context unknown"}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reasoning
          <select
            value={value.thinking_level}
            onChange={(e) => choose({ thinking_level: e.target.value })}
          >
            {[
              ["auto", "Auto"],
              ["off", "Off"],
              ["low", "Low"],
              ["medium", "Medium"],
              ["high", "High"],
            ].map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Context limit
          <select
            value={cap || ""}
            onChange={(e) => {
              const next = e.target.value ? Number(e.target.value) : null;
              choose({
                context_cap: next,
                // Auto clears forced; a preset above the selected
                // model's window (or with unknown window) auto-forces.
                // A manually enabled forced stays on for lower presets.
                context_cap_forced:
                  next !== null &&
                  (value.context_cap_forced ||
                    capNeedsForced(next, modelWindow)),
              });
            }}
          >
            <option value="">Auto (model maximum)</option>
            {cap !== null && !PRESETS.includes(cap) && (
              <option value={cap}>
                {formatTokens(cap)} (custom value) · forced
              </option>
            )}
            {PRESETS.map((n) => (
              <option key={n} value={n}>
                {formatTokens(n)}
                {capNeedsForced(n, modelWindow) ? " · forced" : ""}
              </option>
            ))}
          </select>
        </label>
        <p>
          {modelWindow
            ? `Selected model window: ${formatTokens(modelWindow)}. `
            : "Selected model window is unknown. "}
          All presets, including 1000K, are always available: above the window or with an
          unknown window, the limit will be saved {FORCED_WARNING}. An explicit limit
          really trims history to the token budget; Auto keeps the previous
          behavior.
        </p>
        <div className="d-ctx-custom">
          <label>
            Custom value
            <input
              type="text"
              inputMode="decimal"
              placeholder="E.g. 150K or 150000"
              value={custom}
              disabled={busy}
              onChange={(e) => {
                setCustom(e.target.value);
                setCustomErr("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyCustom();
              }}
            />
          </label>
          {customErr && <p role="alert">{customErr}</p>}
          <button
            type="button"
            disabled={busy || !custom.trim()}
            onClick={applyCustom}
          >
            Use this value
          </button>
          <p>
            From {formatTokens(CONTEXT_CAP_MIN)} to{" "}
            {formatTokens(CONTEXT_CAP_MAX)} tokens; applied as forced and
            will be saved when you tap "Save"{" "}
            {scoped ? "for this chat (override)" : "globally (all chats)"}.
          </p>
        </div>
        <label>
          <input
            type="checkbox"
            checked={effectiveForced}
            disabled={busy || cap === null || forcedRequired}
            onChange={(e) => choose({ context_cap_forced: e.target.checked })}
          />{" "}
          Forced
          {cap === null
            ? " — does not apply to Auto"
            : needsForced
              ? modelWindow
                ? ` — required: the limit is above the model window ${formatTokens(modelWindow)}`
                : " — required: the model window is unknown"
              : forcedRequired
                ? " — required for a custom value"
                : ""}
        </label>
        {effectiveForced && cap !== null && (
          <p className="d-ctx-warning" role="alert">
            Limit {formatTokens(cap)} is set {FORCED_WARNING}
            {needsForced
              ? modelWindow
                ? ` (above the selected model window ${formatTokens(modelWindow)}).`
                : " (the selected model window is unknown)."
              : "."}
          </p>
        )}
        <label>
          <input
            type="checkbox"
            checked={value.use_history}
            onChange={(e) => choose({ use_history: e.target.checked })}
          />{" "}
          Use conversation history
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.use_memory}
            onChange={(e) => choose({ use_memory: e.target.checked })}
          />{" "}
          Use memory
        </label>
        <button className="primary" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </Sheet>
  );
}

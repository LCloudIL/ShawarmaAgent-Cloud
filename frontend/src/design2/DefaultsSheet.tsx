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
        `Введите число токенов или значение с K/M, от ${formatTokens(CONTEXT_CAP_MIN)} до ${formatTokens(CONTEXT_CAP_MAX)} (например 150K).`,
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
      title="Настройки моделей и чатов"
      backLabel={backLabel}
    >
      <div className="d-model d-ctx-defaults">
        {err && <p role="alert">{err}</p>}
        {chatId ? (
          <div
            className="d-ctx-scope"
            role="radiogroup"
            aria-label="Область настроек"
          >
            <label>
              <input
                type="radio"
                name="defaults-scope"
                checked={!scoped}
                onChange={() => switchScope(false)}
              />{" "}
              Глобально (все чаты)
            </label>
            <label>
              <input
                type="radio"
                name="defaults-scope"
                checked={scoped}
                onChange={() => switchScope(true)}
              />{" "}
              Этот чат (override)
            </label>
          </div>
        ) : null}
        <p>
          {scoped
            ? "Этот чат (override): значения ниже переопределяют глобальные настройки только для этого чата."
            : chatId
              ? "Глобально (все чаты): общие значения действуют для новых чатов; сохранённые overrides существующих чатов не затираются."
              : "Это глобальные настройки: они действуют для всех чатов (новые чаты и чаты без собственного override)."}
        </p>
        <label>
          Провайдер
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
            <option value="">Системный default</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Модель
          <select
            value={value.model_id || ""}
            onChange={(e) => choose({ model_id: e.target.value || null })}
          >
            <option value="">Default провайдера</option>
            {models.map((m) => (
              <option key={m.model_id} value={m.model_id}>
                {m.name || m.model_id}
                {m.context_window
                  ? ` · ${formatTokens(m.context_window)}`
                  : " · контекст неизвестен"}
              </option>
            ))}
          </select>
        </label>
        <label>
          Рассуждения
          <select
            value={value.thinking_level}
            onChange={(e) => choose({ thinking_level: e.target.value })}
          >
            {[
              ["auto", "Авто"],
              ["off", "Выкл"],
              ["low", "Низкие"],
              ["medium", "Средние"],
              ["high", "Высокие"],
            ].map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Лимит контекста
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
            <option value="">Авто (максимум модели)</option>
            {cap !== null && !PRESETS.includes(cap) && (
              <option value={cap}>
                {formatTokens(cap)} (своё значение) · forced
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
            ? `Окно выбранной модели: ${formatTokens(modelWindow)}. `
            : "Окно выбранной модели неизвестно. "}
          Все пресеты, включая 1000K, доступны всегда: выше окна или при
          неизвестном окне лимит сохранится {FORCED_WARNING}. Явный лимит
          реально обрезает историю под бюджет токенов; Авто сохраняет прежнее
          поведение.
        </p>
        <div className="d-ctx-custom">
          <label>
            Своё значение
            <input
              type="text"
              inputMode="decimal"
              placeholder="Например 150K или 150000"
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
            Использовать это значение
          </button>
          <p>
            От {formatTokens(CONTEXT_CAP_MIN)} до{" "}
            {formatTokens(CONTEXT_CAP_MAX)} токенов; применяется как forced и
            запишется по кнопке «Сохранить»{" "}
            {scoped ? "для этого чата (override)" : "глобально (все чаты)"}.
          </p>
        </div>
        <label>
          <input
            type="checkbox"
            checked={effectiveForced}
            disabled={busy || cap === null || forcedRequired}
            onChange={(e) => choose({ context_cap_forced: e.target.checked })}
          />{" "}
          Принудительно (forced)
          {cap === null
            ? " — для Авто не применяется"
            : needsForced
              ? modelWindow
                ? ` — обязательно: лимит выше окна модели ${formatTokens(modelWindow)}`
                : " — обязательно: окно модели неизвестно"
              : forcedRequired
                ? " — обязательно для своего значения"
                : ""}
        </label>
        {effectiveForced && cap !== null && (
          <p className="d-ctx-warning" role="alert">
            Лимит {formatTokens(cap)} задан {FORCED_WARNING}
            {needsForced
              ? modelWindow
                ? ` (выше окна выбранной модели ${formatTokens(modelWindow)}).`
                : " (окно выбранной модели неизвестно)."
              : "."}
          </p>
        )}
        <label>
          <input
            type="checkbox"
            checked={value.use_history}
            onChange={(e) => choose({ use_history: e.target.checked })}
          />{" "}
          Использовать историю диалога
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.use_memory}
            onChange={(e) => choose({ use_memory: e.target.checked })}
          />{" "}
          Использовать память
        </label>
        <button className="primary" disabled={busy} onClick={() => void save()}>
          {busy ? "Сохраняю…" : "Сохранить"}
        </button>
      </div>
    </Sheet>
  );
}

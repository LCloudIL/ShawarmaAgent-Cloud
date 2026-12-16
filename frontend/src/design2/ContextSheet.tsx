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
  cap === null ? "Авто" : formatTokens(cap);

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
  "принудительно (forced): провайдер может отклонить запрос, если модель " +
  "на самом деле не поддерживает такой контекст";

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
    ? "этот чат"
    : s === "global"
      ? "общие настройки"
      : s === "auto"
        ? "авто"
        : s === "none"
          ? "обычный ответ"
          : "текущее поведение";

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
      ? "Контекст: нет данных"
      : "Контекст: загрузка…"
    : cap
      ? `≈ ${formatTokens(used!)} / ${formatTokens(cap)} · ${percent}%` +
        (forced ? " · forced" : "")
      : `≈ ${formatTokens(used!)} · окно неизвестно` +
        (forced ? " · forced" : "");
  const aria = info
    ? `Контекст: оценка следующего запроса ${used} токенов` +
      (cap
        ? ` из ${cap}, ${percent} процентов`
        : ", окно модели неизвестно") +
      (forced ? ", лимит задан принудительно (forced)" : "") +
      ". Открыть опции контекста"
    : "Опции контекста";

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
        `Введите число токенов или значение с K/M, от ${formatTokens(CONTEXT_CAP_MIN)} до ${formatTokens(CONTEXT_CAP_MAX)} (например 150K).`,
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
        title="Контекст чата"
        backLabel="Чат"
      >
        <div className="d-model d-ctx-sheet">
          {err && <p role="alert">{err}</p>}
          {!info ? (
            <p>{failed ? "Не удалось загрузить данные контекста." : "Загрузка…"}</p>
          ) : (
            <>
              <p>
                Оценка следующего запроса: ≈{" "}
                {formatTokens(info.estimate.input_tokens + draftTokens)} токенов
                {draftTokens > 0 &&
                  ` (включая черновик ≈ ${formatTokens(draftTokens)})`}
                {cap
                  ? ` из ${formatTokens(cap)} (${percent}% лимита)`
                  : "; окно модели неизвестно"}
                . История до учёта черновика: {info.estimate.history_jobs} из{" "}
                {info.estimate.history_jobs_total} последних ответов; при
                отправке подбор пересчитается с черновиком.
              </p>
              <p>
                {info.actual
                  ? info.actual.input_tokens === null
                    ? "Последний фактический запрос: число входных токенов неизвестно."
                    : `Последний фактический запрос: ${formatTokens(info.actual.input_tokens)} входных токенов (${info.actual.model || "модель неизвестна"}).`
                  : "Фактического usage ещё нет."}{" "}
                Оценка не включает память, документы и изображения.
              </p>
              {(info.budget.over_budget ||
                (info.budget.input_budget !== null &&
                  info.budget.explicit_cap &&
                  info.estimate.input_tokens + draftTokens >
                    info.budget.input_budget)) && (
                <p role="alert">
                  Оценка выше бюджета лимита: история будет обрезана, текущий
                  запрос не урезается.
                </p>
              )}
              <h3>Лимит контекста</h3>
              <div className="d-ctx-caps" role="group" aria-label="Лимит контекста">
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
                  ? `Окно модели: ${formatTokens(info.model.context_window)}. Авто — максимум модели; явный лимит реально обрезает историю под бюджет. Пресеты выше окна доступны и сохранятся ${FORCED_WARNING}.`
                  : `Окно модели неизвестно: любой явный лимит сохранится ${FORCED_WARNING}.`}
              </p>
              {forced && info.settings.context_cap !== null && (
                <p className="d-ctx-warning" role="alert">
                  Сейчас лимит {formatTokens(info.settings.context_cap)}{" "}
                  задан {FORCED_WARNING}
                  {forcedOverWindow
                    ? info.model.context_window
                      ? ` (выше окна модели ${formatTokens(info.model.context_window)}).`
                      : " (окно модели неизвестно)."
                    : "."}
                </p>
              )}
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
                  Принудительно (forced)
                  {customNeedsForced &&
                    " — обязательно для своего значения, выше окна или при неизвестном окне"}
                </label>
                {customErr && <p role="alert">{customErr}</p>}
                <button
                  type="button"
                  disabled={busy || !custom.trim()}
                  onClick={() => void applyCustom()}
                >
                  Применить своё значение
                </button>
                <p>
                  От {formatTokens(CONTEXT_CAP_MIN)} до{" "}
                  {formatTokens(CONTEXT_CAP_MAX)} токенов; своё значение
                  применяется как forced.
                </p>
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={info.settings.use_history}
                  disabled={busy}
                  onChange={(e) => void save({ use_history: e.target.checked })}
                />{" "}
                Использовать историю диалога
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={info.settings.use_memory}
                  disabled={busy}
                  onChange={(e) => void save({ use_memory: e.target.checked })}
                />{" "}
                Использовать память
              </label>
              <h3>Эффективные настройки</h3>
              <dl className="d-ctx-effective">
                <div>
                  <dt>Модель</dt>
                  <dd>
                    {info.model.provider_name || "Провайдер неизвестен"} ·{" "}
                    {info.model.model_id || "не выбрана"} (
                    {sourceLabel(info.settings.sources.model)})
                  </dd>
                </div>
                <div>
                  <dt>Рассуждения</dt>
                  <dd>
                    {info.settings.thinking_level} (
                    {sourceLabel(info.settings.sources.thinking_level)})
                  </dd>
                </div>
                <div>
                  <dt>Память</dt>
                  <dd>
                    {info.settings.use_memory ? "вкл" : "выкл"} (
                    {sourceLabel(info.settings.sources.use_memory)})
                  </dd>
                </div>
                <div>
                  <dt>История</dt>
                  <dd>
                    {info.settings.use_history ? "вкл" : "выкл"} (
                    {sourceLabel(info.settings.sources.use_history)})
                  </dd>
                </div>
                <div>
                  <dt>Лимит контекста</dt>
                  <dd>
                    {capLabel(info.settings.context_cap)}
                    {forced && " · forced (принудительно)"}
                    {forcedOverWindow &&
                      (info.model.context_window
                        ? " · выше окна модели"
                        : " · окно модели неизвестно")}{" "}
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
                  <dt>Суб-агенты</dt>
                  <dd>
                    {info.executor.name || "обычный ответ"} (
                    {sourceLabel(info.executor.source)})
                  </dd>
                </div>
                <div>
                  <dt>Метаданные модели</dt>
                  <dd>
                    окно{" "}
                    {info.model.context_window
                      ? formatTokens(info.model.context_window)
                      : "неизвестно"}
                    , max output{" "}
                    {info.model.max_output
                      ? formatTokens(info.model.max_output)
                      : "неизвестно"}
                    , reasoning{" "}
                    {info.model.supports_reasoning === null
                      ? "неизвестно"
                      : info.model.supports_reasoning
                        ? "да"
                        : "нет"}
                  </dd>
                </div>
              </dl>
              <button type="button" disabled={busy} onClick={() => void reset()}>
                Сбросить к наследованию
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenModel();
                }}
              >
                Выбрать модель
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenDefaults();
                }}
              >
                Общие настройки
              </button>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}

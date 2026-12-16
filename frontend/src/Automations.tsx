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
  queued: "В очереди",
  running: "В работе",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
};
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", {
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
        : "Не удалось получить ответ сервера",
    );
  return data;
}
const message = (e: unknown) =>
  e instanceof TypeError || e instanceof DOMException
    ? "Проверьте соединение с сервером"
    : String((e as Error).message);

export default function Automations({ chatId }: { chatId: string }) {
  const [state, setState] = useState<State>();
  const [target, setTarget] = useState(chatId);
  const [chain, setChain] = useState(false);
  const [error, setError] = useState("");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("Правила");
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
      setTab("Правила");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const title = (id: string) =>
    state?.chats.find((c) => c.id === id)?.title || "Чат";
  return (
    <div className="auto-panel" aria-busy={busy}>
      <div className="au-tabs">
        {["Правила", "Создать", "Журнал"].map((t) => (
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
      {!state && !network && <p>Загрузка…</p>}
      {state &&
        tab === "Создать" &&
        (!target ? (
          <p>Сначала отправьте сообщение в новый чат.</p>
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
              Чат для задания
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
              Когда запускать
              <select
                value={Number(chain)}
                onChange={(e) => setChain(e.target.value === "1")}
              >
                <option value="0">По расписанию · cron</option>
                <option value="1">После успешного ответа в другом чате</option>
              </select>
            </label>
            {chain ? (
              <>
                <label>
                  Исходный чат
                  <select required name="source" key={target} defaultValue="">
                    <option value="" disabled>
                      {state.chats.length > 1
                        ? "Выберите чат"
                        : "Нужен второй чат"}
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
                  Добавить ответ в конец или вместо {"{{result}}"} (до 16 000
                  знаков)
                </label>
              </>
            ) : (
              <>
                <div className="au-pair">
                  <label>
                    Выражение cron
                    <input
                      required
                      name="cron"
                      defaultValue="0 9 * * 1-5"
                      maxLength={160}
                    />
                  </label>
                  <label>
                    Часовой пояс IANA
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
                  Минута · час · день месяца · месяц · день недели (0 и 7 — вс).
                  Например, 0 9 * * 1-5 — в 09:00 по будням.
                </small>
              </>
            )}
            <label>
              Задание
              <textarea
                name="prompt"
                required
                rows={3}
                maxLength={16000}
                placeholder="Подготовь утренний отчёт…"
              />
            </label>
            <label>
              Период в местном времени · необязательно
              <div className="au-pair">
                <input type="datetime-local" name="start" aria-label="Начало" />
                <input
                  type="datetime-local"
                  name="end"
                  aria-label="Окончание"
                />
              </div>
            </label>
            {!chain && (
              <label className="au-check">
                <input type="checkbox" name="skip" />
                Пропускать запуски с задержкой более 30 минут
              </label>
            )}
            <label>
              Всего запусков
              <input
                name="count"
                type="number"
                min="1"
                max="1000000"
                placeholder="Без ограничения"
              />
            </label>
            <button disabled={busy} className="primary">
              Создать правило
            </button>
          </form>
        ))}
      {state && tab === "Правила" && (
        <>
          {!state.rules.length ? (
            <p>
              Правил пока нет. Нажмите «Создать», чтобы настроить расписание или
              связать чаты.
            </p>
          ) : (
            <small>Все чаты · время запуска на устройстве ({local})</small>
          )}
          {state.rules.map((r) => (
            <div key={r.id} className="au-item">
              <div className="au-row">
                <b>
                  {r.remaining === 0
                    ? "Завершено"
                    : r.paused
                      ? "На паузе"
                      : r.next_at
                        ? stamp(r.next_at)
                        : "Ждёт ответа"}
                </b>
                {r.cron && !r.paused && r.remaining !== 0 && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Создать дополнительное задание без изменения счётчика и расписания?",
                        )
                      )
                        void change("POST", r.id + "/run");
                    }}
                  >
                    Сейчас
                  </button>
                )}
                {r.remaining !== 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={r.paused ? "Возобновить" : "Приостановить"}
                    onClick={() =>
                      void change("PATCH", r.id, { paused: !r.paused })
                    }
                  >
                    {r.paused ? <Play /> : <Pause />}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Удалить правило"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Удалить правило? Уже созданные задания останутся.",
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
                    (r.forward_result ? " (с ответом)" : "")
                  : r.cron + " · " + r.tz}{" "}
                → {title(r.chat_id)}
                {r.remaining !== null && ` · Осталось: ${r.remaining}`}
              </small>
              {(r.starts_at || r.ends_at) && (
                <small>
                  {" "}
                  {r.starts_at && "С " + stamp(r.starts_at)}{" "}
                  {r.ends_at && "до " + stamp(r.ends_at)}
                </small>
              )}
              <p>{r.prompt}</p>
            </div>
          ))}
        </>
      )}
      {state && tab === "Журнал" && (
        <>
          <small>
            {state.runs.length
              ? `Последние 100 запусков · ${local}`
              : "Запусков пока нет."}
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

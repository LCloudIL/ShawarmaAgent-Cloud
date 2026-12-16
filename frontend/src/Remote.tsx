import { useEffect, useState, type KeyboardEvent } from "react";

type Action = { action: string; selector: string; value: string };
type BrowserSession = { id: string; name: string; domain: string; cookie_count: number };
type RemoteRun = {
  id: string;
  status: string;
  url: string;
  frame?: {
    step: number;
    frame: string;
    tabs: number;
    current: number;
    host: string;
    url?: string;
    expires_in?: number;
    cdp?: boolean;
  };
  live_frame?: { frame: string; host?: string; url?: string; ts?: number; cdp?: boolean };
  waiting: boolean;
  recording: Action[];
};

export default function Remote({
  chatId,
  hosts,
  back,
}: {
  chatId: string;
  hosts: string[];
  back: () => void;
}) {
  const [run, show] = useState<RemoteRun | null>(null);
  const [sessions, setSessions] = useState<BrowserSession[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [saveSessionName, setSaveSessionName] = useState("");
  const [url, path] = useState(
    hosts[0] ? "https://" + hosts[0] + "/" : "https://example.org/",
  );
  const [navUrl, setNavUrl] = useState("");
  const [typed, setTyped] = useState("");
  const [hideTyped, setHideTyped] = useState(false);
  const [msg, notice] = useState("");
  const [busy, lock] = useState(false);
  const [title, name] = useState("");
  const [selector, pick] = useState("");
  const [value, write] = useState("");

  const query = "?chat_id=" + encodeURIComponent(chatId);
  const active = run?.status === "running" || run?.status === "queued";
  const frame = active ? run?.frame : null;
  const displayFrame = (active && run?.live_frame?.frame) || frame?.frame || "";

  useEffect(() => {
    fetch("/api/browser/sessions")
      .then((r) => (r.ok ? r.json() : { sessions: [] }))
      .then((d) => setSessions(d.sessions || []))
      .catch(() => {});
  }, [active]);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    let es: EventSource | null = null;

    async function poll() {
      try {
        const r = await fetch("/api/remote" + query, { cache: "no-store" });
        if (!r.ok) throw Error();
        const data: RemoteRun | null = await r.json();
        if (!alive) return;
        show(data);
        if (data && (data.status === "running" || data.status === "queued") && !es) {
          es = new EventSource("/api/remote/" + data.id + "/stream");
          es.onmessage = (ev) => {
            if (!alive) return;
            const d: RemoteRun = JSON.parse(ev.data);
            show(d);
            if (d.status !== "running" && d.status !== "queued") {
              es?.close();
              es = null;
            }
          };
          es.onerror = () => {
            es?.close();
            es = null;
          };
        }
      } catch {
        if (alive) notice("Не удалось обновить окно.");
      } finally {
        if (alive && !es) timer = window.setTimeout(poll, 900);
      }
    }
    void poll();
    return () => {
      alive = false;
      es?.close();
      clearTimeout(timer);
    };
  }, [query]);

  async function post(endpoint: string, body: object, success = "") {
    if (busy) return;
    lock(true);
    notice("");
    try {
      const r = await fetch("/api/" + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.detail || "Ошибка запроса");
      if (endpoint.startsWith("remote/"))
        show((prev) => (prev ? { ...prev, waiting: true } : null));
      if (success) notice(success);
    } catch (e) {
      notice(e instanceof Error ? e.message : "Ошибка соединения");
    } finally {
      lock(false);
    }
  }

  const action = (a: string, v = "", s = "") => {
    if (!frame || run?.waiting || busy) return;
    void post(
      "remote/" + run?.id,
      {
        step: frame.step,
        next: a === "finish" ? null : { action: a, value: v, selector: s },
      },
      a === "save_session"
        ? "Сессия зашифрована и сохранена."
        : a === "extend"
          ? "Сеанс продлён на 5 минут."
          : "",
    );
  };

  function handleKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!frame || run?.waiting || busy) return;
    if (["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      action("key", e.key);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      action("type", e.key);
    }
  }

  return (
    <div className="stForm" style={{ maxWidth: "100%", gap: 12 }}>
      <button onClick={back}>← К сценариям</button>
      <p>
        Живой CDP-браузер (до 15 мин с автопродлением). Нажми на поле на экране и
        печатай напрямую с клавиатуры — поддерживаются POST-логины, формы и
        зашифрованное сохранение сессий (куки).
      </p>
      {!active && (
        <>
          <small>
            {hosts.length
              ? `Разрешено: ${hosts.join(", ")}`
              : "Политика: любой публичный HTTPS (кроме приватных сетей)"}
          </small>
          <input
            value={url}
            aria-label="Открыть адрес"
            onChange={(e) => path(e.target.value)}
          />
          {sessions.length > 0 && (
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              Загрузить сохранённую сессию (куки / логин):
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
              >
                <option value="">Чистый браузер (без кук)</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.domain} · {s.cookie_count} кук)
                  </option>
                ))}
              </select>
            </label>
          )}
          <input
            value={saveSessionName}
            placeholder="Сохранить сессию после работы (имя, опционально)"
            maxLength={64}
            onChange={(e) => setSaveSessionName(e.target.value)}
          />
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              post(
                "remote" + query,
                {
                  url,
                  session_id: sessionId || null,
                  save_session_name: saveSessionName.trim() || null,
                },
                "Запуск живого браузера…",
              )
            }
          >
            Открыть живую страницу
          </button>
        </>
      )}
      {active && (
        <div className="line" style={{ flexWrap: "wrap", gap: 8 }}>
          <small>
            {frame
              ? `${run?.live_frame?.host || frame.host} · шаг ${frame.step} · вкладка ${1 + frame.current}/${frame.tabs}${run?.live_frame?.cdp || frame.cdp ? " · LIVE CDP" : ""}`
              : "Ожидание браузера…"}
          </small>
          <div style={{ display: "flex", gap: 6 }}>
            {frame && (
              <button disabled={busy || run?.waiting} onClick={() => action("extend")}>
                +5 мин
              </button>
            )}
            <button
              disabled={busy || run?.waiting}
              onClick={() =>
                frame
                  ? action("finish")
                  : void fetch("/api/jobs/" + run?.id, { method: "DELETE" })
              }
            >
              Завершить
            </button>
          </div>
        </div>
      )}
      {frame && displayFrame && (
        <>
          <div className="ww-url-bar">
            <input
              placeholder={run?.live_frame?.url || frame.url || "https://..."}
              value={navUrl}
              onChange={(e) => setNavUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && navUrl.trim()) action("goto", navUrl.trim());
              }}
            />
            <button disabled={!navUrl.trim()} onClick={() => action("goto", navUrl.trim())}>
              Перейти
            </button>
          </div>
          <div tabIndex={0} className="ww-stage focusable" onKeyDown={handleKey}>
            <img
              style={{
                width: "100%",
                borderRadius: 8,
                cursor: run?.waiting ? "progress" : "crosshair",
              }}
              alt="Серверная вкладка"
              draggable={false}
              src={"data:image/jpeg;base64," + displayFrame}
              onClick={(e) => {
                e.currentTarget.parentElement?.focus();
                const b = e.currentTarget.getBoundingClientRect();
                action(
                  "point",
                  Math.floor(((e.clientX - b.x) * 1366) / b.width) +
                    "," +
                    Math.floor(((e.clientY - b.y) * 840) / b.height),
                );
              }}
            />
          </div>
          <fieldset
            disabled={run?.waiting || busy}
            style={{ border: 0, minWidth: 0, padding: 0, display: "grid", gap: 8 }}
          >
            <div className="ww-kbd-bar">
              <input
                type={hideTyped ? "password" : "text"}
                placeholder="Вводи текст / пароль в активное поле…"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && typed) {
                    const t = typed;
                    setTyped("");
                    action("type", t);
                  }
                }}
              />
              <button type="button" onClick={() => setHideTyped((v) => !v)}>
                {hideTyped ? "Показать" : "Пароль"}
              </button>
              <button
                className="primary"
                disabled={!typed}
                onClick={() => {
                  const t = typed;
                  setTyped("");
                  action("type", t);
                }}
              >
                Ввести
              </button>
              <button onClick={() => action("key", "Enter")}>↵</button>
              <button onClick={() => action("key", "Backspace")}>⌫</button>
              <button onClick={() => action("key", "Tab")}>Tab</button>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button onClick={() => action("back")}>Назад</button>
              <button onClick={() => action("scroll", "-640")}>↑</button>
              <button onClick={() => action("scroll", "640")}>↓</button>
              <button onClick={() => action("scroll", "0")}>Обновить</button>
              <button onClick={() => action("save_session", saveSessionName.trim() || frame.host)}>
                Сохранить сессию
              </button>
              {Array.from({ length: frame.tabs }, (_, i) => (
                <button key={i} onClick={() => action("tab", String(i))}>
                  Вкладка {i + 1}
                </button>
              ))}
            </div>

            <details>
              <summary style={{ fontSize: 13 }}>Точный ввод по CSS-селектору</summary>
              <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                <input
                  aria-label="Селектор"
                  placeholder="CSS-селектор, например article"
                  value={selector}
                  onChange={(e) => pick(e.target.value)}
                />
                <input
                  aria-label="Текст или адрес"
                  placeholder="Текст или адрес новой вкладки"
                  value={value}
                  onChange={(e) => write(e.target.value)}
                />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button disabled={!selector || !value} onClick={() => action("fill", value, selector)}>
                    Заполнить
                  </button>
                  <button disabled={!selector} onClick={() => action("extract", "", selector)}>
                    Взять текст
                  </button>
                  <button disabled={!value} onClick={() => action("newtab", value)}>
                    Новая вкладка
                  </button>
                </div>
              </div>
            </details>
          </fieldset>
        </>
      )}
      {msg && <p role="status">{msg}</p>}
      {!active && run && (
        <>
          <small>
            {run.status === "done"
              ? "Готово. Итог и снимки доступны в «Запусках»."
              : "Сеанс завершён или прерван. Проверьте журнал."}{" "}
            Записано шагов: {run.recording.length}.
          </small>
          <input
            value={title}
            placeholder="Название нового сценария"
            maxLength={64}
            onChange={(e) => name(e.target.value)}
          />
          <button
            disabled={busy || !title.trim()}
            onClick={() =>
              post(
                "pilot" + query,
                { name: title, url: run.url, steps: run.recording.slice(0, 20) },
                "Сценарий сохранён. Перейдите к списку.",
              )
            }
          >
            Сохранить запись как сценарий
          </button>
        </>
      )}
    </div>
  );
}

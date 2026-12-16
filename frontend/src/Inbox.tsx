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
  queued: "В очереди",
  running: "Обработка",
  done: "Готово",
  cancelled: "Отменено",
  failed: "Ошибка",
};
const active = (r: Rule) =>
  !!r.folder && !r.stopped && (r.remaining > 0 || r.busy);
const mode = (s: string) =>
  s === "local"
    ? "Извлечение текста"
    : s === "csv"
      ? "Сводка CSV · Linux"
      : "Анализ моделью";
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
      "Составь краткое резюме, выпиши даты, суммы и действия. Неизвестные данные пометь явно.",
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
        fail("Не удалось обновить данные. Проверьте подключение.");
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
        "Остановить правило и отменить его активные задания? Уже отправленные данные отозвать нельзя.",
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
      fail(e instanceof Error ? e.message : "Повторите попытку.");
    } finally {
      lock(false);
    }
  }
  return (
    <div className="inb">
      <section>
        <div className="inbFlow">
          <span>
            <FolderInput /> Папка
          </span>
          <ArrowRight />
          <span>
            {agent ? <Bot /> : <ScanText />}
            {agent ? "Анализ" : csv ? "Linux" : "Текст"}
          </span>
          <ArrowRight />
          <span>
            <FileCheck2 />
            {agent ? "MD" : "TXT"}
          </span>
        </div>
        <h3>Правило для папки</h3>
        <p>
          Сервер берёт по одному документу, даже если телефон выключен. Сначала
          уже добавленные, затем новые или изменённые. Результат сохраняется вне
          папки, исходник остаётся на месте.
        </p>
        {!state ? (
          <p>Читаем настройки…</p>
        ) : !available.length ? (
          <button className="primary" onClick={open}>
            Создать папку в «Файлах»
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
                Откуда брать документы
                <select
                  required
                  value={current?.id || ""}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">Выберите папку</option>
                  {available.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.name} · {f.count} шт.
                    </option>
                  ))}
                </select>
              </label>
              <div className="inbPair">
                <label>
                  Язык сканов
                  <select
                    disabled={csv}
                    value={lang}
                    onChange={(e) => setLang(e.target.value)}
                  >
                    <option value="mixed">RU + UK + EN</option>
                    <option value="ru">Русский</option>
                    <option value="uk">Українська</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label>
                  Лимит попыток
                  <select value={limit} onChange={(e) => cap(+e.target.value)}>
                    {[1, 2, 3, 5, 10].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              {csv ? (
                <small>
                  Только CSV до 64 КиБ: шапка, 2–64 столбца, до 2 000 строк.
                  Разделитель — запятая, точка с запятой или табуляция. Для
                  числовых столбцов: сумма, среднее, минимум, максимум. Другие
                  файлы пропускаются.
                </small>
              ) : (
                <small>
                  PDF: OCR первых 5 страниц. Для остальных документов — до 100
                  000 знаков из предпросмотра. Ошибки и отмены тоже расходуют
                  попытку.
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
                      ? "С моделью"
                      : a === "csv"
                        ? "CSV · Linux"
                        : "Без ИИ"}
                  </button>
                ))}
              </div>
              {agent ? (
                <>
                  <label>
                    Задача для каждого файла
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
                      Разрешаю передавать до 16 000 знаков из каждого документа
                      этой папки, включая будущие, в{" "}
                      {state.profile.split(" · ").slice(0, 2).join(" · ")}. До{" "}
                      {limit * 4} запросов, возможна оплата. Без истории и
                      памяти чата.
                    </span>
                  </label>
                </>
              ) : csv ? (
                <small>
                  {state.compute
                    ? "Фиксированная программа Python, без модели и сети. Потребуется работающий runner."
                    : "Вычисления отключены. Нужен профиль compute с gVisor."}
                </small>
              ) : (
                <small>
                  Только ваш сервер. Нет запросов к модели, доступа к терминалу
                  или внешним сайтам.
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
                Включить правило
              </button>
            </fieldset>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      <section>
        <div className="inbTitle">
          <h3>Наблюдение</h3>
          <button
            onClick={() => {
              fail("");
              void refresh();
            }}
            aria-label="Обновить автопилот"
          >
            <RefreshCw />
          </button>
        </div>
        {!state?.rules.some(active) && <p>Нет активных правил.</p>}
        {state?.rules.filter(active).map((r) => (
          <div className="inbRow" key={r.id}>
            <strong>
              {state.folders.find((f) => f.id === r.folder)?.name || r.label}
            </strong>
            <small>
              {mode(r.mode)} · {r.lang} · осталось {r.remaining}
            </small>
            {r.goal && <p>{r.goal}</p>}
            {r.mode === "agent" && r.profile !== state.profile && (
              <p role="alert">
                Смена профиля. Остановите и создайте правило заново.
              </p>
            )}
            <button disabled={busy} onClick={() => save(r)}>
              <PauseCircle />
              Остановить
            </button>
          </div>
        ))}
        <h3>Последние запуски</h3>
        {state?.runs.length === 0 && (
          <p>Здесь появятся результаты, вызовы инструментов и ошибки.</p>
        )}
        {state?.runs.map((r) => (
          <div className="inbRow" key={r.id}>
            <small>
              {new Date(r.created_at).toLocaleString("ru-RU")} ·{" "}
              {r.phase || status[r.status]}
            </small>
            <strong>{r.source_name}</strong>
            {!!r.tools.length && (
              <small>Инструменты: {r.tools.join(", ")}</small>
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
            <summary>Завершённые правила</summary>
            {state.rules
              .filter((r) => !active(r))
              .map((r) => (
                <p key={r.id}>
                  {r.label} · {mode(r.mode)} ·{" "}
                  {r.stopped
                    ? "остановлено"
                    : !r.folder
                      ? "нет папки"
                      : "лимит исчерпан"}
                </p>
              ))}
          </details>
        )}
      </section>
    </div>
  );
}

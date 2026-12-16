import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Database,
  HardDrive,
  Layers,
  RefreshCw,
  Server,
  Cpu,
  ListChecks,
  Boxes,
} from "lucide-react";
import "./Monitor.css";

const statuses = {
  running: "В работе",
  queued: "В очереди",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
};
const filters = { active: "Активные", recent: "Завершённые", failed: "Ошибки" };
const services = {
  model: "Основная модель",
  chatgpt: "ChatGPT",
  copilot: "GitHub Copilot",
  browser: "Браузер",
  compute: "Лаборатория",
  sources: "Веб-источники",
  mcp: "Сервер MCP",
  embeddings: "Смысловой поиск",
  push: "Web Push",
  telegram: "Telegram",
};
type Filter = keyof typeof filters;
type Job = {
  seq: number;
  status: keyof typeof statuses;
  kind: string;
  created_at: string | null;
  started: string | null;
  finished_at: string | null;
  seconds: number | null;
};
type Queue = Record<Filter, Job[]> & {
  counts: Record<keyof typeof statuses, number>;
};
type Snapshot = {
  at: string;
  database: boolean;
  redis: boolean | null;
  worker: { seen: string; age: number } | null;
  jobs: Queue | null;
  services: Record<keyof typeof services, boolean>;
  warnings?: string[];
  events?: { id: number; category: string; message: string; detail: string; created_at: string }[];
  storage: {
    total: number;
    jobs: number;
    files: number | null;
    photos: number | null;
  } | null;
  runtime: {
    cpu: { percent: number; seconds: number } | null;
    rss: number | null;
    disk: { total: number; used: number; free: number } | null;
  };
};
const stamp = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
function duration(n: number | null) {
  if (n === null || n < 0) return "—";
  if (n < 1) return "< 1 с";
  if (n < 60) return `${Math.floor(n)} с`;
  if (n < 3600) return `${Math.floor(n / 60)} мин ${Math.floor(n % 60)} с`;
  return `${Math.floor(n / 3600)} ч ${Math.floor((n / 60) % 60)} мин`;
}
function bytes(n?: number | null) {
  if (n == null) return "—";
  const k = n ? Math.min(4, Math.floor(Math.log2(n) / 10)) : 0;
  return `${(n / 1024 ** k).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ${["Б", "КиБ", "МиБ", "ГиБ", "ТиБ"][k]}`;
}
function QueueView({ jobs }: { jobs: Queue }) {
  const [filter, select] = useState<Filter>("active");
  const { running, queued, failed, done, cancelled } = jobs.counts;
  const totals = {
    active: running + queued,
    recent: done + failed + cancelled,
    failed,
  };
  return (
    <div className="mo-panel">
      <div className="mo-line">
        <h3>
          <ListChecks /> Задачи
        </h3>
        <span>
          {running} в работе · {queued} в очереди
        </span>
      </div>
      <div className="mo-filters" role="group" aria-label="Фильтр задач">
        {(Object.keys(filters) as Filter[]).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={filter === k}
            onClick={() => select(k)}
          >
            {filters[k]} <span>{totals[k]}</span>
          </button>
        ))}
      </div>
      {jobs[filter].length ? (
        <>
          <div className="mo-feed">
            {jobs[filter].map((j) => (
              <details key={j.seq}>
                <summary>
                  <span className="mo-kind">
                    #{j.seq} · {j.kind}
                    <small>{stamp(j.created_at)}</small>
                  </span>
                  <span className={`mo-state mo-${j.status}`}>
                    {statuses[j.status]}
                  </span>
                  <span className="mo-time">{duration(j.seconds)}</span>
                </summary>
                <div className="mo-stamps">
                  Старт: {stamp(j.started)} · Завершение: {stamp(j.finished_at)}
                </div>
              </details>
            ))}
          </div>
          <p>
            {totals[filter] > 20 && `Показано 20 из ${totals[filter]}. `}
            {filter === "active"
              ? "Сначала запущенные. Для очереди указано время ожидания."
              : "Новые по дате создания сверху. Время работы без ожидания."}{" "}
            Рядом с номером — дата создания. Прочерк — нет замера.
          </p>
        </>
      ) : (
        <p className="mo-empty">
          {filter === "active"
            ? "Очередь пуста. Сейчас ничего не выполняется."
            : filter === "failed"
              ? "В истории нет задач с ошибками."
              : "В истории ещё нет завершённых задач."}
        </p>
      )}
    </div>
  );
}
function Dashboard({ data }: { data: Snapshot }) {
  const {
    database,
    redis,
    worker,
    storage,
    runtime: { cpu, rss, disk },
  } = data;
  const fresh = worker && worker.age >= 0 && worker.age <= 30;
  return (
    <>
      <div className="mo-core">
        {(
          [
            [Server, "API", "Ответ получен", true],
            [
              Database,
              "PostgreSQL",
              database ? "Запрос выполнен" : "Сбой проверки",
              database,
            ],
            [
              Layers,
              "Redis",
              redis === null
                ? "Не задан"
                : redis
                  ? "Есть ответ PING"
                  : "Сбой проверки",
              redis,
            ],
            [
              Activity,
              "Исполнитель",
              worker && worker.age >= 0
                ? `${duration(worker.age)} назад`
                : "Нет данных",
              fresh ? true : null,
            ],
          ] as const
        ).map(([Icon, name, value, ok]) => (
          <div key={name} className="mo-tile">
            <span>
              <Icon />
              {name}
            </span>
            <span
              className={`mo-state ${ok === true ? "mo-done" : ok === false ? "mo-failed" : "mo-queued"}`}
            >
              {value}
            </span>
          </div>
        ))}
      </div>
      <p className="mo-note">
        {worker && `Последний сигнал: ${stamp(worker.seen)}. `}
        {!database
          ? "Без подключения к базе проверить исполнителя нельзя."
          : fresh
            ? "Исполнитель отмечается при запуске задачи или обработке очереди. Это не проверка всех процессов."
            : "Свежий сигнал за 30 с не подтверждён. Исполнители могут быть заняты. Если очередь не движется, проверьте worker и beat."}
      </p>
      {data.jobs ? (
        <QueueView jobs={data.jobs} />
      ) : (
        <p role="alert">
          Не удалось прочитать историю задач. Проверьте подключение к базе и
          обновление схемы.
        </p>
      )}
      <div className="mo-pair">
        <div className="mo-panel">
          <h3>
            <Cpu /> Среда API
          </h3>
          <div className="mo-line">
            <span>CPU процесса{cpu && ` за ${duration(cpu.seconds)}`}</span>
            {cpu ? `${cpu.percent.toLocaleString("ru-RU")} %` : "—"}
          </div>
          <div className="mo-line">
            <span>Память процесса · RSS</span>
            {bytes(rss)}
          </div>
          <div className="mo-line">
            <span>На диске свободно</span>
            {disk ? `${bytes(disk.free)} из ${bytes(disk.total)}` : "—"}
          </div>
          {disk && disk.total > 0 && (
            <progress
              aria-label="Занято на диске API"
              value={disk.used}
              max={disk.total}
            />
          )}
          <p>
            100 % CPU — одно ядро. Для замера нужны два снимка. Диск виден из
            API, не обязательно совпадает с диском базы.
          </p>
        </div>
        <div className="mo-panel">
          <h3>
            <HardDrive /> Хранилище
          </h3>
          <div className="mo-line">
            <span>Вся база PostgreSQL</span>
            {bytes(storage?.total)}
          </div>
          <div className="mo-line">
            <span>Задачи и вложенные фото</span>
            {bytes(storage?.jobs)}
          </div>
          <div className="mo-line">
            <span>Файлы пространств</span>
            {bytes(storage?.files)}
          </div>
          <div className="mo-line">
            <span>Снимки браузера</span>
            {bytes(storage?.photos)}
          </div>
          <p>
            Выбранные таблицы с индексами уже учтены в размере базы. Прочерк —
            нет данных.
          </p>
        </div>
      </div>
      <div className="mo-panel">
        <h3>
          <Boxes /> Настройки сервисов
        </h3>
        <p>
          По параметрам API. Доступность, вход в аккаунты и баланс не
          проверяются. Внешние запросы не отправляются.
        </p>
        <div className="mo-services">
          {(Object.keys(services) as (keyof typeof services)[]).map((k) => (
            <div className="mo-line" key={k}>
              {services[k]}
              <span className={data.services[k] ? "mo-on" : ""}>
                {data.services[k] ? "Параметры заданы" : "Не настроено"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
export default function Monitor() {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: number, request: AbortController | undefined;
    async function load() {
      if (document.hidden || request) return;
      window.clearTimeout(timer);
      setBusy(true);
      const current = (request = new AbortController());
      const timeout = window.setTimeout(() => current.abort(), 12000);
      try {
        const r = await fetch("/api/monitor", {
          cache: "no-store",
          signal: current.signal,
        });
        if (request !== current) return;
        if (r.status === 401 || r.status === 403) {
          setData(undefined);
          setError("Требуется повторный вход.");
          return;
        }
        if (!r.ok) throw Error();
        const next = await r.json();
        if (request === current) {
          setData(next);
          setError("");
        }
      } catch {
        if (request === current)
          setError("Нет свежих данных. Проверьте соединение, API и Redis.");
      } finally {
        clearTimeout(timeout);
        if (request === current) {
          request = undefined;
          setBusy(false);
          timer = window.setTimeout(load, 10000);
        }
      }
    }
    function stop() {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    const visibility = () => (document.hidden ? stop() : void load());
    refresh.current = load;
    document.addEventListener("visibilitychange", visibility);
    void load();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, []);
  return (
    <div className="mo" aria-label="Состояние сервера">
      <div className="mo-line mo-top">
        <span>
          {data
            ? `${error ? "Последний снимок" : "Снимок"} · ${stamp(data.at)}`
            : busy
              ? "Получаем данные…"
              : "Нет снимка"}
          <small>Автообновление каждые 10 с</small>
        </span>
        <button type="button" disabled={busy} onClick={() => refresh.current()}>
          <RefreshCw /> Обновить
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {data?.warnings?.map((w, i) => (
        <div
          key={i}
          role="alert"
          style={{
            padding: "10px 14px",
            borderRadius: 12,
            background: "rgba(255, 149, 0, 0.14)",
            color: "var(--ios-orange)",
            fontSize: "var(--ios-footnote)",
            fontWeight: 500,
          }}
        >
          ⚠️ {w}
        </div>
      ))}
      {data && (
        <div className={error ? "mo-stale" : ""}>
          <Dashboard data={data} />
          {data.events && data.events.length > 0 && (
            <div className="mo-panel" style={{ marginTop: 12 }}>
              <div className="mo-line">
                <h3>События и предупреждения</h3>
                <span>{data.events.length}</span>
              </div>
              {data.events.slice(0, 10).map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    fontSize: "var(--ios-footnote)",
                    color: "var(--ios-label-secondary)",
                    padding: "6px 0",
                    borderTop: "0.5px solid var(--ios-separator)",
                  }}
                >
                  <strong>[{ev.category}]</strong> {ev.message} ·{" "}
                  {stamp(ev.created_at)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

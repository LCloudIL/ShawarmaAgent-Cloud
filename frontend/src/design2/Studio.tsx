import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ListChecks,
  Users,
  BadgeCheck,
  Package,
  Plug,
  ScanText,
  FolderTree,
  Activity,
  Workflow,
  ShieldCheck,
  Terminal,
  HardDrive,
  MonitorPlay,
  ChevronLeft,
  X,
  Search,
  LibraryBig,
  Bot,
  SlidersHorizontal,
  Network,
  FolderOpen,
  Bell,
  Globe,
  Settings2,
  Wrench,
  ChevronRight,
} from "lucide-react";
import "./surfaces.css";

const Missions = lazy(() => import("../Missions")),
  Swarm = lazy(() => import("../Swarm")),
  Approvals = lazy(() => import("../Approvals")),
  Bundles = lazy(() => import("../Bundles")),
  Integrations = lazy(() => import("../Integrations"));
const Ocr = lazy(() => import("../Ocr")),
  Drive = lazy(() => import("../Drive")),
  Monitor = lazy(() => import("../Monitor")),
  Inbox = lazy(() => import("../Inbox"));
const Pilot = lazy(() => import("../Pilot")),
  Lab = lazy(() => import("../Lab")),
  Transfer = lazy(() => import("../Transfer")),
  Devices = lazy(() => import("../Devices"));
const Library = lazy(() => import("../Library")),
  Teams = lazy(() => import("../Teams")),
  Models = lazy(() => import("../Models")),
  Automations = lazy(() => import("../Automations")),
  Spaces = lazy(() => import("../Spaces")),
  Notifications = lazy(() => import("../Notifications")),
  BrowserTools = lazy(() => import("../BrowserTools"));

// Stable index map for direct deep links (Settings -> page, CTA -> page 3, etc.)
const entries = [
  ["Профиль чата", "Название и системные инструкции", Settings2],
  ["Память и навыки", "Факты о вас и инструкции SKILL.md", LibraryBig],
  ["Агенты", "Специалисты и команды", Bot],
  ["Модели и расходы", "Провайдеры, ключи, токены и лимиты", SlidersHorizontal],
  ["Автоматизация", "Cron, часовые пояса и цепочки", Network],
  ["Пространства", "Файлы, поиск и история диалогов", FolderOpen],
  ["Уведомления", "Web Push и Telegram", Bell],
  ["Веб-страницы", "Разбор текста, HTML и ссылок", Globe],
  ["Команды и журнал", "Вычисления, время, статистика и MCP", Wrench],
  ["Браузер", "Живой CDP-браузер, куки и сценарии", MonitorPlay],
  ["Лаборатория", "Linux, Python, Pandas и файлы", Terminal],
  ["Перенос данных", "Зашифрованные копии и восстановление", HardDrive],
  ["Устройства", "Активные сеансы и выход", ShieldCheck],
  ["Файлы", "Папки, версии, корзина и обмен с Linux", FolderTree],
  ["Распознавание", "OCR фото и PDF · RU, UK, EN", ScanText],
  ["Состояние сервера", "Очередь, доступность и хранилище", Activity],
  ["Автопилот", "Обработка документов в папке без телефона", Workflow],
  ["Миссии", "Цель, план, проверка и отчёт", ListChecks],
  ["Субагенты", "Параллельные сессии и синтез", Users],
  ["Подтверждения", "Проверка текста перед отправкой в Telegram", BadgeCheck],
  ["Пакеты навыков", "SKILL.md, материалы и версии", Package],
  ["Интеграции", "Сервисы и подключение", Plug],
] as const;

// System destinations are reachable through Settings, not duplicated here.
const groups: [string, number[]][] = [
  ["Работа с файлами и сайтами", [13, 14, 9, 7, 10]],
  ["Выполнение задач", [17, 4, 16, 19, 8]],
  ["Агенты и навыки", [2, 18, 1, 20]],
  ["Диалоги", [0, 5]],
];
const tools = groups.flatMap(([, ids]) => ids);
const aliases: Record<number, string> = {
  8: "инструменты /tools /mcp /read",
  9: "browser",
  10: "compute терминал shell",
  13: "drive документы",
  14: "скан",
  17: "задачи",
};
// Tab lifetime only. No chat content or cross-session storage.
let recent: number[] = [];
function Directory({
  query,
  change,
  open,
}: {
  query: string;
  change: (s: string) => void;
  open: (n: number) => void;
}) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const searching = !!words[0];
  function section(name: string, ids: number[]) {
    if (!ids.length) return null;
    return (
      <section key={name}>
        <h2>{name}</h2>
        {ids.map((id) => {
          const [label, detail, Icon] = entries[id];
          return (
            <button
              key={id}
              className="work-link"
              data-tool-idx={id}
              onClick={() => open(id)}
            >
              <Icon aria-hidden="true" />
              <span>
                {label}
                <small>{detail}</small>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          );
        })}
      </section>
    );
  }
  const results = tools.filter((i) => {
    const text =
      `${entries[i][0]} ${entries[i][1]} ${aliases[i] || ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <div className="work-index">
      <label className="ios-search">
        <Search size={18} />
        <input
          type="search"
          aria-label="Найти инструмент"
          placeholder="Поиск инструментов"
          value={query}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {searching ? (
        section(`Найдено: ${results.length}`, results) || (
          <div className="ios-empty" role="status">
            <h3>Ничего не найдено</h3>
            <button className="ios-btn" onClick={() => change("")}>
              Сбросить поиск
            </button>
          </div>
        )
      ) : (
        <>
          {section("Недавние", recent)}
          {groups.map(([name, ids]) =>
            section(
              name,
              ids.filter((i) => !recent.includes(i)),
            ),
          )}
        </>
      )}
    </div>
  );
}

function Tools({ id, insert }: { id: string; insert: (s: string) => void }) {
  const [attempt, retry] = useState(0);
  const [data, set] = useState<{
    remote: boolean;
    sources: string[];
    log: { name: string; prompt: string; ok: boolean }[];
  } | null>();
  useEffect(() => {
    const request = new AbortController();
    set(undefined);
    fetch("/api/tool-log?chat_id=" + encodeURIComponent(id), {
      signal: request.signal,
    })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((value) => {
        if (!request.signal.aborted) set(value);
      })
      .catch(() => {
        if (!request.signal.aborted) set(null);
      });
    return () => request.abort();
  }, [id, attempt]);
  return (
    <div className="stForm">
      <h3>Вставить команду в чат</h3>
      <button onClick={() => insert("/tools ")}>
        /tools · вычисления, время и статистика
      </button>
      <button disabled={!data?.remote} onClick={() => insert("/mcp ")}>
        /mcp · {data && !data.remote ? "не настроено" : "внешние инструменты"}
      </button>
      <small>
        При вызове MCP аргументы могут содержать данные чата и контекста. Они
        передаются настроенному внешнему серверу.
      </small>
      {data === undefined ? (
        <p role="status">Загрузка журнала…</p>
      ) : !data ? (
        <div role="alert">
          Не удалось загрузить журнал и источники.{" "}
          <button onClick={() => retry(attempt + 1)}>Повторить</button>
        </div>
      ) : (
        <>
          <h3>Серверные источники</h3>
          {data.sources?.length ? (
            data.sources.map((s) => (
              <button key={s} onClick={() => insert("/read " + s + " ")}>
                {s}
              </button>
            ))
          ) : (
            <p>Источники не настроены.</p>
          )}
          <h3>Журнал вызовов</h3>
          {data.log?.length ? (
            <div className="ios-list">
              {data.log.slice(0, 20).map((item, i) => (
                <div key={i} className="ios-row">
                  <span className="ios-row-body">
                    {item.name}
                    <small>{item.prompt.slice(0, 80)}</small>
                  </span>
                  <span className={item.ok ? "ios-badge" : "ios-badge red"}>
                    {item.ok ? "OK" : "Ошибка"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p>Вызовов пока не было.</p>
          )}
        </>
      )}
    </div>
  );
}

type Props = {
  initialPage?: number;
  directFrom?: "settings" | "chat";
  missionSeed?: string;
  missionCreated?: () => void;
  chatId: string;
  title: string;
  instructions: string;
  memory: boolean;
  history: boolean;
  close: () => void;
  onBackToOrigin?: () => void;
  onSelect: (id: string) => void;
  onInsert: (s: string) => void;
};

export default function Studio({
  initialPage = -1,
  directFrom,
  missionSeed,
  missionCreated,
  chatId: id,
  title,
  instructions,
  memory,
  history,
  close,
  onBackToOrigin,
  onSelect,
  onInsert,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, filter] = useState("");
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  async function save(form: HTMLFormElement) {
    wait(true);
    fail("");
    try {
      const res = await fetch("/api/setup" + (id ? "/" + id : ""), {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          use_memory: new FormData(form).has("use_memory"),
          use_history: new FormData(form).has("use_history"),
        }),
      });
      if (!res.ok) throw Error();
      onSelect(id || (await res.json()).chat_id);
    } catch {
      fail("Не удалось сохранить. Проверьте длину полей и соединение.");
    } finally {
      wait(false);
    }
  }

  const setup = (
    <form
      className="stForm"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <h3>{id ? "Параметры чата" : "Сначала создайте чат"}</h3>
      <p>
        {id
          ? "Инструкции применяются при следующем запуске, включая запланированные задания."
          : "Создайте пустой чат, чтобы настроить его до первого запроса к модели."}
      </p>
      <label>
        Название
        <input
          name="title"
          maxLength={64}
          required
          defaultValue={title}
          placeholder="Например, Ежедневные отчёты"
        />
      </label>
      <label>
        Системные инструкции
        <textarea
          rows={6}
          name="instructions"
          defaultValue={instructions}
          maxLength={6000}
          placeholder="Пиши на русском, сначала показывай выводы…"
        />
      </label>
      <label className="profile-switch">
        <input name="use_memory" type="checkbox" defaultChecked={memory} />
        Использовать библиотеку памяти и навыков
      </label>
      <label className="profile-switch">
        <input name="use_history" type="checkbox" defaultChecked={history} />
        Передавать модели предыдущие сообщения
      </label>
      <small>
        Применяется и к специалистам. Не удаляет историю и не отключает
        выбранные цитаты документов или системные инструкции.
      </small>
      {error && <div role="alert">{error}</div>}
      <button className="primary" disabled={waiting}>
        {id ? "Сохранить" : "Создать чат"}
      </button>
    </form>
  );

  const [stack, navigate] = useState([entries[initialPage] ? initialPage : -1]);
  const page = stack[stack.length - 1];
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef(new Map<number, number>());
  const parent = stack.at(-2);
  const heading = entries[page]?.[0] || "Инструменты";
  const leave = directFrom && onBackToOrigin ? onBackToOrigin : close;
  const previous =
    parent != null
      ? entries[parent]?.[0] || "Инструменты"
      : directFrom === "settings"
        ? "Настройки"
        : directFrom === "chat"
          ? "Чат"
          : "Инструменты";
  function go(next: number) {
    if (!entries[next] || next === page) return;
    scroll.current.set(page, body.current?.scrollTop || 0);
    scroll.current.delete(next);
    navigate([...stack, next]);
  }
  function back() {
    if (parent != null) navigate(stack.slice(0, -1));
    else if (page >= 0 && !directFrom) navigate([-1]);
    else leave();
  }
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    if (tools.includes(page))
      recent = [page, ...recent.filter((i) => i !== page)].slice(0, 3);
    const node = body.current!;
    node.scrollTop = scroll.current.get(page) || 0;
    node.focus({ preventScroll: true });
  }, [page]);
  return (
    <dialog
      ref={dialog}
      className="work-desk"
      aria-label={heading}
      onClose={back}
      onCancel={(e) => {
        e.preventDefault();
        const layers = dialog.current?.querySelectorAll<HTMLElement>(
          ".ios-sheet-backdrop",
        );
        if (layers?.length) layers[layers.length - 1].click();
        else back();
      }}
    >
      <header className={page < 0 ? "work-top index" : "work-top"}>
        {page >= 0 && (
          <button
            data-testid="studio-back-btn"
            aria-label="Назад"
            title={previous}
            onClick={back}
          >
            <ChevronLeft />
          </button>
        )}
        <div>
          <h1>{heading}</h1>
          {page >= 0 && <small>{title || "Новый чат"}</small>}
        </div>
        <button aria-label="Закрыть студию" onClick={leave}>
          <X />
        </button>
      </header>
      <div ref={body} tabIndex={-1} className="work-scroll" key={page}>
        {page < 0 ? (
          <Directory query={search} change={filter} open={go} />
        ) : (
          <div className="work-page">
            <Suspense fallback={<p role="status">Загрузка…</p>}>
              {!id &&
              [4, 6, 9, 10, 13, 14, 16, 17, 19, 20].includes(page)
                ? setup
                : [
                    setup,
                    <Library chatId={id} />,
                    <Teams chatId={id} />,
                    <Models chatId={id} />,
                    <Automations chatId={id} />,
                    <Spaces chatId={id} onSelect={onSelect} />,
                    <Notifications chatId={id} />,
                    <BrowserTools chatId={id} onInsert={onInsert} />,
                    <Tools id={id} insert={onInsert} />,
                    <Pilot chatId={id} onInsert={onInsert} />,
                    <Lab chatId={id} onInsert={onInsert} />,
                    <Transfer chatId={id} />,
                    <Devices />,
                    <Drive chatId={id} />,
                    <Ocr chatId={id} />,
                    <Monitor />,
                    <Inbox chatId={id} open={() => go(13)} />,
                    <Missions
                      chatId={id}
                      initial={missionSeed}
                      created={missionCreated}
                    />,
                    <Swarm chatId={id} />,
                    <Approvals chatId={id} />,
                    <Bundles chatId={id} />,
                    <Integrations chatId={id} go={go} />,
                  ][page]}
            </Suspense>
          </div>
        )}
      </div>
    </dialog>
  );
}

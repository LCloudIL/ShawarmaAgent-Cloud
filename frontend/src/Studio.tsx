import { lazy, Suspense, useEffect, useRef, useState } from "react";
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
import "./Studio.css";

const Missions = lazy(() => import("./Missions")),
  Swarm = lazy(() => import("./Swarm")),
  Approvals = lazy(() => import("./Approvals")),
  Bundles = lazy(() => import("./Bundles")),
  Integrations = lazy(() => import("./Integrations"));
const Ocr = lazy(() => import("./Ocr")),
  Drive = lazy(() => import("./Drive")),
  Monitor = lazy(() => import("./Monitor")),
  Inbox = lazy(() => import("./Inbox"));
const Pilot = lazy(() => import("./Pilot")),
  Lab = lazy(() => import("./Lab")),
  Transfer = lazy(() => import("./Transfer")),
  Devices = lazy(() => import("./Devices"));
const Library = lazy(() => import("./Library")),
  Teams = lazy(() => import("./Teams")),
  Models = lazy(() => import("./Models")),
  Automations = lazy(() => import("./Automations")),
  Spaces = lazy(() => import("./Spaces")),
  Notifications = lazy(() => import("./Notifications")),
  BrowserTools = lazy(() => import("./BrowserTools"));

// Stable index map for direct deep links (Settings -> page, CTA -> page 3, etc.)
const entries = [
  ["Профиль чата", "Название и системные инструкции", Settings2, "#0088ff"],         // 0
  ["Память и навыки", "Факты о вас и инструкции SKILL.md", LibraryBig, "#ff8d28"],   // 1
  ["Агенты", "Специалисты и команды", Bot, "#6155f5"],                               // 2
  ["Модели и расходы", "Провайдеры, ключи, токены и лимиты", SlidersHorizontal, "#0088ff"], // 3 (Settings)
  ["Автоматизация", "Cron, часовые пояса и цепочки", Network, "#34c759"],            // 4
  ["Пространства", "Файлы, поиск и история диалогов", FolderOpen, "#00c3d0"],        // 5
  ["Уведомления", "Web Push и Telegram", Bell, "#ff383c"],                           // 6 (Settings)
  ["Веб-страницы", "Разбор текста, HTML и ссылок", Globe, "#0088ff"],                // 7
  ["Инструменты", "Вычисления, время, статистика и MCP", Wrench, "#8e8e93"],         // 8
  ["Браузер", "Живой CDP-браузер, куки и сценарии", MonitorPlay, "#0088ff"],         // 9
  ["Лаборатория", "Linux, Python, Pandas и файлы", Terminal, "#34c759"],             // 10
  ["Перенос данных", "Зашифрованные копии и восстановление", HardDrive, "#00c3d0"],  // 11 (Settings)
  ["Устройства", "Активные сеансы и выход", ShieldCheck, "#34c759"],                 // 12 (Settings)
  ["Файлы", "Папки, версии, корзина и обмен с Linux", FolderTree, "#ff8d28"],        // 13
  ["Распознавание", "OCR фото и PDF · RU, UK, EN", ScanText, "#6155f5"],             // 14
  ["Состояние сервера", "Очередь, доступность и хранилище", Activity, "#ff8d28"],    // 15 (Settings)
  ["Автопилот", "Обработка документов в папке без телефона", Workflow, "#00c3d0"],   // 16
  ["Миссии", "Цель, план, проверка и отчёт", ListChecks, "#0088ff"],                 // 17
  ["Субагенты", "Параллельные сессии и синтез", Users, "#6155f5"],                   // 18
  ["Подтверждения", "Проверка текста перед отправкой в Telegram", BadgeCheck, "#34c759"], // 19
  ["Пакеты навыков", "SKILL.md, материалы и версии", Package, "#ff8d28"],            // 20
  ["Интеграции", "Сервисы и подключение", Plug, "#6155f5"],                          // 21 (Settings)
] as const;

// Grouped tool directory — zero duplication with Settings!
// System pages (3, 6, 11, 12, 15, 21) live exclusively in SettingsView.
const TOOL_GROUPS: { title: string; indices: number[] }[] = [
  { title: "Среда и файлы", indices: [9, 10, 13, 14, 7] },
  { title: "Автоматизация и агенты", indices: [17, 4, 16, 18, 2, 19] },
  { title: "Чат и знания", indices: [0, 1, 5, 20, 8] },
];

function Tools({ id, insert }: { id: string; insert: (s: string) => void }) {
  const [data, set] = useState<{
    remote: boolean;
    compute: boolean;
    sources: string[];
    log: { name: string; prompt: string; ok: boolean }[];
  }>();
  const [error, fail] = useState(false);
  useEffect(() => {
    fetch("/api/tool-log?chat_id=" + encodeURIComponent(id))
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(set)
      .catch(() => fail(true));
  }, [id]);
  return (
    <div className="stForm">
      <p>
        В RC8/2.0 ИИ сам вызывает Linux (Python/Shell/Node.js), файлы и MCP прямо
        в обычном чате. Здесь можно вставить ручные команды и посмотреть журнал вызовов.
      </p>
      <button onClick={() => insert("/tools ")}>
        Включить /tools · расчёты, время и статистика
      </button>
      <button disabled={!data?.remote} onClick={() => insert("/mcp ")}>
        Включить /mcp · {data?.remote ? "внешние инструменты" : "не настроено"}
      </button>
      <small>
        В режиме MCP аргументы могут содержать данные из чата и контекста. Они
        передаются настроенному внешнему серверу.
      </small>
      <h3>Серверные источники</h3>
      {data?.sources?.length ? (
        data.sources.map((s) => (
          <button key={s} onClick={() => insert("/read " + s + " ")}>
            {s}
          </button>
        ))
      ) : (
        <p>{error ? "Не удалось загрузить источники." : "Источники не настроены."}</p>
      )}
      <h3>Журнал вызовов</h3>
      {data?.log?.length ? (
        <div className="ios-list">
          {data.log.slice(0, 20).map((row, idx) => (
            <div key={idx} className="ios-row">
              <div className="ios-row-body">
                <span className="ios-row-title">{row.name}</span>
                <span className="ios-row-sub">{row.prompt.slice(0, 80)}</span>
              </div>
              <span className={"ios-badge " + (row.ok ? "green" : "red")}>
                {row.ok ? "OK" : "Ошибка"}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p>Пока вызовов инструментов не было.</p>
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
  const [page, go] = useState(initialPage);
  const [search, filter] = useState("");
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  const isDirectSettings = directFrom === "settings" && initialPage >= 0 && page === initialPage;

  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);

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
      {error}
      <button className="primary" disabled={waiting}>
        {id ? "Сохранить" : "Создать чат"}
      </button>
    </form>
  );

  function handleBack() {
    if (isDirectSettings && onBackToOrigin) {
      onBackToOrigin();
      return;
    }
    go(-1);
  }

  const q = search.trim().toLowerCase();

  return (
    <dialog
      className="studio"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (isDirectSettings && onBackToOrigin) onBackToOrigin();
        else close();
      }}
      aria-label="Инструменты"
    >
      <div className="stHead">
        {page >= 0 && (
          <button
            className="stBackBtn"
            onClick={handleBack}
            aria-label="Назад"
            data-testid="studio-back-btn"
          >
            <ChevronLeft />
            <span>{isDirectSettings ? "Настройки" : "Инструменты"}</span>
          </button>
        )}
        <div>
          <strong>{page < 0 ? "Инструменты" : entries[page][0]}</strong>
          <small>{page < 0 ? "Рабочая среда агента · без дубляжа настроек" : title || "Новый чат"}</small>
        </div>
        <button
          onClick={isDirectSettings && onBackToOrigin ? onBackToOrigin : close}
          aria-label="Закрыть студию"
        >
          <X />
        </button>
      </div>
      <div
        className={"stBody " + (page < 0 ? "sa-screen-enter" : "sa-push-enter")}
        key={page}
      >
        {page < 0 ? (
          <>
            <input
              type="search"
              className="stFind"
              placeholder="Найти инструмент: браузер, Linux, OCR, миссии…"
              aria-label="Найти в Инструментах"
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            {TOOL_GROUPS.map((grp) => {
              const items = grp.indices.filter((i) => {
                const [name, desc] = entries[i];
                return !q || (name + " " + desc).toLowerCase().includes(q);
              });
              if (!items.length) return null;
              return (
                <section key={grp.title} className="stGroup">
                  <div className="stGroupTitle">{grp.title}</div>
                  <div className="stGrid">
                    {items.map((i) => {
                      const [name, desc, Icon, color] = entries[i];
                      return (
                        <button key={i} onClick={() => go(i)} data-tool-idx={i}>
                          <span className="stIconBadge" style={{ background: color }}>
                            <Icon />
                          </span>
                          <span>
                            {name}
                            <small>{desc}</small>
                          </span>
                          <ChevronRight />
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </>
        ) : (
          <Suspense fallback="Загрузка…">
            {!id &&
            [2, 4, 6, 9, 10, 13, 14, 16, 17, 18, 19, 20].includes(page)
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
        )}
      </div>
    </dialog>
  );
}

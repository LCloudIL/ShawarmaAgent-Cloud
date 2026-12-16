import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWide } from "./navigation";
import {
  CalendarClock,
  CheckCircle2,
  Check,
  ChevronDown,
  ChevronLeft,
  Ellipsis,
  LayoutGrid,
  LogOut,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  SearchX,
  Settings,
  Share,
  X,
} from "lucide-react";
import "./chrome.css";

type Action = () => void;

export function Header(props: {
  title: string;
  model: string;
  mode: "chat" | "select" | "schedule";
  count: number;
  back: Action;
  pick: Action;
  more: Action;
  cancel: Action;
  share: Action;
  create: Action;
  wide: boolean;
  collapsed: boolean;
}) {
  const { mode, count, wide, collapsed } = props;
  const title = props.title.trim() || "Новый чат";
  const model = props.model.trim() || "Настроить модель";
  const toggle = wide && mode === "chat";
  const back = toggle
    ? collapsed
      ? "Показать список чатов"
      : "Скрыть список чатов"
    : mode === "chat"
      ? "Назад к списку чатов"
      : "Назад";
  const Back = !toggle
    ? ChevronLeft
    : collapsed
      ? PanelLeftOpen
      : PanelLeftClose;

  return (
    <header className="d2c-bar" data-d2-header={mode}>
      {mode === "select" ? (
        <>
          <button
            type="button"
            className="d2c-round"
            aria-label="Отмена"
            title="Отмена"
            onClick={props.cancel}
          >
            <X aria-hidden="true" />
          </button>
          <h2 className="d2c-heading" aria-live="polite">
            Выбрано: {count}
          </h2>
          <button
            type="button"
            className="d2c-round"
            aria-label="Экспорт"
            title="Экспорт"
            disabled={!count}
            onClick={props.share}
          >
            <Share aria-hidden="true" />
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="d2c-round"
            onClick={props.back}
            title={back}
            aria-label={back}
            aria-expanded={toggle ? !collapsed : undefined}
          >
            <Back aria-hidden="true" />
          </button>
          {mode === "chat" ? (
            <>
              <button
                type="button"
                className="d2c-pick"
                data-d2-center=""
                data-testid="header-model-picker"
                title={`${title} · ${model}`}
                aria-label={`${title}. ${model}. Выбрать модель`}
                aria-haspopup="dialog"
                onClick={props.pick}
              >
                <span className="d2c-heading" dir="auto">
                  {title}
                </span>
                <span className="d2c-model">
                  <span dir="auto">{model.split("/").pop() || model}</span>
                  <ChevronDown aria-hidden="true" size={14} />
                </span>
              </button>
              <button
                type="button"
                className="d2c-round"
                aria-label="Действия чата"
                title="Действия чата"
                data-testid="header-more"
                aria-haspopup="dialog"
                onClick={props.more}
              >
                <Ellipsis aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <h2 className="d2c-heading">
                {"Расписание"}
              </h2>
              {mode === "schedule" && (
                <span className="d2c-context-hint">Задания</span>
              )}
            </>
          )}
        </>
      )}
    </header>
  );
}

const sections = [
  ["chats", "Чаты", MessagesSquare, "tab-chats"],
  ["tools", "Инструменты", LayoutGrid, "tab-tools"],
  ["settings", "Настройки", Settings, "sidebar-settings"],
] as const;

function initials(name: string) {
  const words = name.match(/[\p{L}\p{N}]+/gu);
  if (!words) return <MessageCircle size={21} />;
  return words
    .slice(0, 2)
    .map((word) => String.fromCodePoint(word.codePointAt(0)!))
    .join("")
    .toUpperCase();
}

export function ChatList(props: {
  rows: {
    id: string;
    title: string;
    preview: string;
    time: string;
    busy: boolean;
  }[];
  active: string;
  choose: (id: string) => void;
  create: Action;
  schedule: Action;
  logout: Action;
  tab: (id: string) => void;
  current: string;
}) {
  const wide = useWide();
  const [query, setQuery] = useState("");
  const feedTop = useRef(0);
  const search = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLElement>(null);
  const term = query.trim().toLowerCase();
  const rows = term
    ? props.rows.filter(
        (row) =>
          (row.title || "Без названия").toLowerCase().includes(term) ||
          row.preview.toLowerCase().includes(term),
      )
    : props.rows;

  // On remount bring the open conversation into view, not on every update.
  useLayoutEffect(() => {
    const list = feed.current;
    if (!list) return;
    list.scrollTop = feedTop.current;
    const item = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (
      feedTop.current === 0 &&
      item &&
      item.offsetTop + item.offsetHeight > list.clientHeight
    ) {
      list.scrollTop =
        item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
      feedTop.current = list.scrollTop;
    }
  }, [props.active]);
  useEffect(() => {
    const list = feed.current;
    if (!list) return;
    const save = () => {
      feedTop.current = list.scrollTop;
    };
    list.addEventListener("scroll", save, { passive: true });
    return () => {
      save();
      list.removeEventListener("scroll", save);
    };
  }, []);

  function filter(value: string) {
    setQuery(value);
    if (feed.current) feed.current.scrollTop = 0;
  }

  return (
    <section className="d2c-inbox" aria-label="Чаты">
      <div className="d2c-top">
        <h1>Чаты</h1>
        <button
          type="button"
          className="d2c-round"
          aria-label="Расписание"
          title="Расписание"
          onClick={props.schedule}
        >
          <CalendarClock aria-hidden="true" />
        </button>
        <button
          type="button"
          className="d2c-round d2c-add"
          aria-label="Новый чат"
          title="Новый чат"
          onClick={props.create}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
      <div className="d2c-find" role="search">
        <Search size={19} aria-hidden="true" />
        <input
          type="search"
          placeholder="Поиск чатов"
          aria-label="Поиск чатов"
          ref={search}
          value={query}
          onChange={(e) => filter(e.target.value)}
          autoComplete="off"
          enterKeyHint="search"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              filter("");
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (term && rows.length === 1) props.choose(rows[0].id);
              else search.current?.blur();
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="Очистить поиск"
            onClick={() => {
              filter("");
              search.current?.focus();
            }}
          >
            <X aria-hidden="true" size={18} />
          </button>
        )}
      </div>
      <nav className="d2c-feed" aria-label="Список чатов" ref={feed}>
        {rows.map((row) => {
          const name = row.title.trim() || "Без названия";
          const selected = row.id === props.active;
          return (
            <button
              type="button"
              className="d2c-entry"
              key={row.id}
              title={name}
              aria-current={selected ? "page" : undefined}
              aria-label={selected ? `${name}, текущий чат` : name}
              onClick={() => props.choose(row.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                props.choose(row.id);
              }}
            >
              <span className="d2c-avatar" aria-hidden="true">
                {initials(name)}
              </span>
              <span className="d2c-meta">
                <span className="d2c-line">
                  <strong dir="auto">{name}</strong>
                  {row.time && <span className="d2c-time">{row.time}</span>}
                </span>
                <span className="d2c-line">
                  {selected && (
                    <span className="d2c-current" aria-hidden="true">
                      <Check aria-hidden="true" size={13} strokeWidth={2.6} />
                      <span>Текущий</span>
                    </span>
                  )}
                  {row.busy ? (
                    <span className="d2c-busy">Агент работает…</span>
                  ) : (
                    <span className="d2c-preview" dir="auto">
                      {row.preview || "Нет сообщений"}
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}
        {!rows.length && (
          <div className="d2c-empty" role="status">
            {term ? (
              <SearchX aria-hidden="true" />
            ) : (
              <MessagesSquare aria-hidden="true" />
            )}
            <strong>{term ? "Чаты не найдены" : "Пока нет чатов"}</strong>
            {term
              ? "Попробуйте другой запрос"
              : "Нажмите «+», чтобы начать разговор"}
          </div>
        )}
      </nav>
      <nav className="d2c-sections" aria-label="Разделы">
        {sections.map(([id, label, Icon, testId]) => (
          <button
            key={id}
            type="button"
            data-testid={wide ? testId : `ios-tab-${id}`}
            data-d2-tab={id}
            aria-current={props.current === id ? "page" : undefined}
            onClick={() => props.tab(id)}
          >
            <Icon size={22} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  FileText,
  Folder,
  History,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import "./Spaces.css";

type Chat = { id: string; title: string; space_id: string | null };
type Index = { spaces: { id: string; name: string }[]; chats: Chat[] };
type Entry = {
  id: string;
  chat_id: string;
  prompt: string;
  result: string | null;
  created_at: string;
  status: string;
};
type Page = { rows: Entry[]; next: string | null };
type Doc = { id: string; name: string; size: number; excerpt: string };
type Tab = "Чаты" | "История" | "Файлы";
const base = "/api/spaces";
const files = (id: string) => `/chats/${encodeURIComponent(id)}/files`;
const statuses: Record<string, string> = {
  queued: "В очереди",
  running: "В работе",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
};
async function api<T>(
  path: string,
  method = "GET",
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const form = body instanceof FormData;
  const res = await fetch(base + path, {
    method,
    signal,
    headers: body && !form ? { "Content-Type": "application/json" } : undefined,
    body: form ? body : JSON.stringify(body),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || !result)
    throw new Error(
      typeof result?.detail === "string"
        ? result.detail
        : "Не удалось выполнить запрос",
    );
  return result;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Ошибка соединения";
}

export default function Spaces({
  chatId,
  onSelect,
}: {
  chatId: string;
  onSelect: (id: string) => void;
}) {
  const [index, setIndex] = useState<Index>({ spaces: [], chats: [] });
  const [cid, setCid] = useState(chatId);
  const [tab, setTab] = useState<Tab>("Чаты");
  const [folder, setFolder] = useState("*");
  const [filter, setFilter] = useState("");
  const [edit, setEdit] = useState<{ path: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, refresh] = useState(0);
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Page>();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [fid, setFid] = useState("");
  const [preview, setPreview] = useState("");
  const [snippet, setSnippet] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const current = index.chats.find((c) => c.id === cid);
  const space = index.spaces.find((s) => s.id === folder);
  const file = docs.find((d) => d.id === fid);
  const params = new URLSearchParams({ chat: cid, term: search }).toString();
  const cursor = cursors.at(-1) || "0";
  const visible = index.chats.filter(
    (c) =>
      (folder === "*" || (c.space_id || "") === folder) &&
      c.title.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    setLoading(true);
    setError("");
    setPage(undefined);
    setDocs([]);
    setPreview("");
    setSnippet("");
    async function load() {
      const data = await api<Index>("", "GET", undefined, signal);
      if (signal.aborted) return;
      setIndex(data);
      if (tab === "История") {
        const p = await api<Page>(
          `/history?${params}&before=${cursor}`,
          "GET",
          undefined,
          signal,
        );
        if (!signal.aborted) setPage(p);
      }
      if (tab === "Файлы" && cid) {
        const list = await api<Doc[]>(files(cid), "GET", undefined, signal);
        if (!signal.aborted) setDocs(list);
        if (fid) {
          const detail = await api<{ preview: string }>(
            files(cid) + "/" + fid,
            "GET",
            undefined,
            signal,
          );
          if (!signal.aborted) setPreview(detail.preview);
        }
      }
    }
    load()
      .catch((e) => {
        if (!signal.aborted) setError(message(e));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [version, tab, cid, params, cursor, fid]);

  async function mutate(
    path: string,
    method: string,
    body?: object,
    done?: (id: string) => void,
  ) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id: string }>(path, method, body);
      done?.(result.id);
      refresh((v) => v + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function change(next: Tab, id = cid) {
    setTab(next);
    setCid(id);
    setEdit(null);
    setCursors([]);
    setFid("");
    setSearch("");
    setTerm("");
    setError("");
  }
  function pagination() {
    return (
      <div className="sp-line sp-pages">
        <button
          type="button"
          disabled={!cursors.length}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          <ArrowLeft />
          Новее
        </button>
        <small>Стр. {cursors.length + 1}</small>
        <button
          type="button"
          disabled={!page?.next}
          onClick={() => {
            if (page?.next) setCursors([...cursors, page.next]);
          }}
        >
          Старее
          <ArrowRight />
        </button>
      </div>
    );
  }
  return (
    <div className="z-spaces">
      <fieldset disabled={busy}>
        <div className="sp-line sp-tabs">
          {(["Чаты", "История", "Файлы"] as Tab[]).map((t, i) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => change(t)}
            >
              {[<Folder />, <History />, <FileText />][i]}
              {t}
            </button>
          ))}
        </div>
        {error && (
          <div role="alert">
            {error}
            <button type="button" onClick={() => refresh((v) => v + 1)}>
              Обновить
            </button>
          </div>
        )}
        {loading && <small role="status">Загрузка…</small>}
        {busy && <small role="status">Сохранение…</small>}
        {tab === "Чаты" ? (
          <>
            <div className="sp-line">
              <select
                aria-label="Пространство"
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value);
                  setEdit(null);
                }}
              >
                <option value="*">
                  Все пространства · {index.chats.length}
                </option>
                <option value="">Без пространства</option>
                {index.spaces.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                title="Создать пространство"
                onClick={() => setEdit({ path: "", name: "" })}
              >
                <Plus />
                Создать
              </button>
              {space && (
                <>
                  <button
                    type="button"
                    aria-label="Переименовать пространство"
                    onClick={() =>
                      setEdit({ path: "/" + space.id, name: space.name })
                    }
                  >
                    <Pencil />
                  </button>
                  <button
                    type="button"
                    aria-label="Удалить пространство"
                    onClick={() => {
                      if (
                        confirm(
                          "Удалить пространство? Чаты и файлы сохранятся.",
                        )
                      )
                        mutate("/" + space.id, "DELETE", undefined, () => {
                          setFolder("*");
                          setEdit(null);
                        });
                    }}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
            {edit && (
              <form
                className="sp-card"
                onSubmit={(e) => {
                  e.preventDefault();
                  mutate(
                    edit.path,
                    edit.path ? "PATCH" : "POST",
                    { name: edit.name },
                    (id) => {
                      if (!edit.path) {
                        setFolder(id);
                        setFilter("");
                      }
                      setEdit(null);
                    },
                  );
                }}
              >
                <label>
                  {edit.path.includes("chats")
                    ? "Название чата"
                    : "Название пространства"}
                  <input
                    autoFocus
                    maxLength={100}
                    required
                    value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                  />
                </label>
                <div className="sp-line">
                  <button className="sp-action" disabled={!edit.name.trim()}>
                    Сохранить
                  </button>
                  <button type="button" onClick={() => setEdit(null)}>
                    Отмена
                  </button>
                </div>
              </form>
            )}
            <input
              type="search"
              aria-label="Название чата"
              placeholder="Поиск по названию чата"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {!loading && !visible.length && (
              <p>
                Нет чатов. Переместите чат сюда из списка «Все пространства».
              </p>
            )}
            {visible.map((c) => (
              <div
                key={c.id}
                className={"sp-card" + (c.id === chatId ? " sp-current" : "")}
              >
                <div className="sp-line">
                  <button
                    type="button"
                    className="sp-title"
                    onClick={() => onSelect(c.id)}
                  >
                    {c.title}
                    <ArrowRight />
                  </button>
                  <button
                    type="button"
                    aria-label={"Переименовать чат " + c.title}
                    onClick={() =>
                      setEdit({ path: "/chats/" + c.id, name: c.title })
                    }
                  >
                    <Pencil />
                  </button>
                </div>
                <div className="sp-line">
                  <select
                    aria-label={"Переместить чат " + c.title}
                    value={c.space_id || ""}
                    onChange={(e) =>
                      mutate("/chats/" + c.id, "PUT", {
                        space_id: e.target.value || null,
                      })
                    }
                  >
                    <option value="">Без пространства</option>
                    {index.spaces.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    title="История чата"
                    onClick={() => change("История", c.id)}
                  >
                    <History />
                    История
                  </button>
                  <button
                    type="button"
                    title="Файлы чата"
                    onClick={() => change("Файлы", c.id)}
                  >
                    <FileText />
                    Файлы
                  </button>
                </div>
              </div>
            ))}
          </>
        ) : (
          <select
            aria-label="Чат"
            value={cid}
            onChange={(e) => change(tab, e.target.value)}
          >
            <option value="">
              {tab === "История" ? "Все чаты" : "Выберите чат"}
            </option>
            {index.chats.map((c) => (
              <option value={c.id} key={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}
        {tab === "История" && (
          <>
            <form
              className="sp-line"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(term.trim());
                setCursors([]);
                refresh((v) => v + 1);
              }}
            >
              <input
                type="search"
                value={term}
                maxLength={160}
                aria-label="Поиск по всей истории"
                placeholder="Запрос или ответ"
                onChange={(e) => setTerm(e.target.value)}
              />
              <button className="sp-action">
                <Search />
                Найти
              </button>
            </form>
            <a href={`${base}/history?${params}&export=true`} download>
              <Download />
              {search
                ? `Скачать результаты «${search}»`
                : "Скачать всю историю"}{" "}
              · JSON
            </a>
            {page &&
              (!page.rows.length ? (
                <p>Сообщений не найдено</p>
              ) : (
                <>
                  {pagination()}
                  {page.rows.map((r) => (
                    <div key={r.id} className="sp-card">
                      <button
                        type="button"
                        className="sp-title"
                        onClick={() => onSelect(r.chat_id)}
                      >
                        {index.chats.find((c) => c.id === r.chat_id)?.title ||
                          "Открыть чат"}
                        <ArrowRight />
                      </button>
                      <small>
                        {new Date(r.created_at).toLocaleString("ru")} ·{" "}
                        {statuses[r.status] || r.status}
                      </small>
                      <b>Вы</b>
                      <p>{r.prompt}</p>
                      {r.result && (
                        <>
                          <b>Ответ</b>
                          <p>{r.result}</p>
                        </>
                      )}
                    </div>
                  ))}
                  {pagination()}
                </>
              ))}
          </>
        )}
        {tab === "Файлы" && current && (
          <>
            <input
              ref={input}
              hidden
              type="file"
              accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.json"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                e.target.value = "";
                if (!chosen) return;
                if (!chosen.size || chosen.size > 5242880) {
                  setError("Размер файла: от 1 байта до 5 МиБ");
                  return;
                }
                const body = new FormData();
                body.append("file", chosen);
                mutate(files(cid), "POST", body, setFid);
              }}
            />
            <button
              type="button"
              className="sp-action"
              onClick={() => input.current?.click()}
            >
              <Upload />
              Загрузить файл
            </button>
            <small>
              PDF до 100 страниц, DOCX, XLSX, TXT, MD, CSV и JSON (UTF-8) · до 5
              МиБ · файлов: {docs.length}/20
            </small>
            <details className="sp-limits">
              <summary>Какие документы Word и Excel подходят?</summary>
              <p>
                Простые DOCX и XLSX без пароля, макросов, внешних ссылок и
                встроенных объектов. До 16 МиБ после распаковки и 4 МиБ на
                часть. В DOCX читаются абзацы и таблицы до 2 000 строк суммарно.
              </p>
              <p>
                XLSX: до 16 листов, 2 000 строк и 25 000 ячеек на книгу, до 128
                столбцов. Простые формулы заменяются пометкой «[формула]» без
                вычисления, сложные могут привести к отказу в загрузке.
              </p>
            </details>
            <p>
              Модель получает только включённые фрагменты из этого чата. Они
              отправляются при каждом запуске, в том числе по расписанию, пока
              вы их не отключите.
            </p>
            {docs.map((d) => (
              <div className="sp-card" key={d.id}>
                <div className="sp-line">
                  <button
                    type="button"
                    className="sp-title"
                    aria-expanded={fid === d.id}
                    onClick={() => setFid(fid === d.id ? "" : d.id)}
                  >
                    {d.name}
                  </button>
                  <a
                    aria-label={"Скачать " + d.name}
                    href={`${base}${files(cid)}/${d.id}?download=true`}
                    download
                  >
                    <Download />
                  </a>
                  <button
                    type="button"
                    aria-label={"Удалить " + d.name}
                    onClick={() => {
                      if (confirm(`В корзину: ${d.name}? Выбранный фрагмент будет отключён.`))
                        mutate(
                          files(cid) + "/" + d.id,
                          "DELETE",
                          undefined,
                          () => setFid(""),
                        );
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
                <small>
                  {Math.ceil(d.size / 1024)} КБ ·{" "}
                  {d.excerpt ? "Фрагмент включён" : "Не отправляется модели"}
                </small>
                {d.excerpt && (
                  <>
                    <p className="sp-quote">{d.excerpt}</p>
                    <button
                      type="button"
                      onClick={() =>
                        mutate(files(cid) + "/" + d.id, "PUT", { excerpt: "" })
                      }
                    >
                      Отключить фрагмент
                    </button>
                  </>
                )}
                {file?.id === d.id &&
                  !loading &&
                  (preview.trim() ? (
                    <>
                      <small>
                        Выделите до 3 000 символов из первых 100 000. До трёх
                        файлов на чат.
                      </small>
                      {/\.xlsx$/i.test(d.name) && (
                        <small>
                          Показаны исходные значения, в том числе скрытые. Даты
                          могут быть числами. Формулы не вычисляются.
                        </small>
                      )}
                      <textarea
                        aria-label="Текст для выделения"
                        wrap={/\.(xlsx|csv)$/i.test(d.name) ? "off" : "soft"}
                        spellCheck={false}
                        rows={9}
                        readOnly
                        value={preview}
                        onSelect={(e) => {
                          const el = e.currentTarget;
                          setSnippet(
                            el.value
                              .slice(el.selectionStart, el.selectionEnd)
                              .trim(),
                          );
                        }}
                      />
                      {snippet && <p className="sp-quote">{snippet}</p>}
                      <button
                        type="button"
                        className="sp-action"
                        disabled={!snippet || Array.from(snippet).length > 3000}
                        onClick={() =>
                          mutate(files(cid) + "/" + d.id, "PUT", {
                            excerpt: snippet,
                          })
                        }
                      >
                        {d.excerpt ? "Заменить" : "Включить"} фрагмент ·{" "}
                        {Array.from(snippet).length}
                      </button>
                    </>
                  ) : (
                    <p>
                      Нет доступного текста. Распознавание сканов не
                      поддерживается.
                    </p>
                  ))}
              </div>
            ))}
          </>
        )}
      </fieldset>
    </div>
  );
}

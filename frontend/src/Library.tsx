import { useEffect, useRef, useState } from "react";
import {
  Download,
  FilePlus2,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import "./Library.css";

type Entry = {
  kind: "memory" | "skill";
  title: string;
  body: string;
  scope: "global" | "chat";
  enabled: boolean;
  relevant: boolean;
};
type Row = Entry & { id: string; updated: string };
type Props = { chatId: string };
const kinds = { memory: "Память", skill: "Навыки" };
const scopes = { global: "Все чаты", chat: "Этот чат" };

async function request<T>(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(
      typeof data?.detail === "string"
        ? data.detail
        : "Не удалось обработать запрос.",
    );
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

// Read the title as a hint only. Never interpret YAML or render imported markup.
function skillTitle(body: string) {
  const front = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  return (
    front
      ?.match(/^name:[ \t]*(.+)$/im)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") ||
    body.match(/^#\s+(.+)$/m)?.[1] ||
    "Новый навык"
  ).slice(0, 120);
}

export default function Library({ chatId }: Props) {
  return <Panel chatId={chatId} key={chatId} />;
}

function Panel({ chatId }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [kind, setKind] = useState<Entry["kind"]>("memory");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const [draft, setDraft] = useState<Entry | null>(null);
  const [editing, setEditing] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const md = useRef<HTMLInputElement>(null);
  const json = useRef<HTMLInputElement>(null);
  const suffix = chatId ? "?chat_id=" + encodeURIComponent(chatId) : "";
  const url = (path = "") => "/api/library" + path + suffix;
  const root = url();
  useEffect(() => {
    let live = true;
    request<Row[]>(root)
      .then((data) => {
        if (live) setRows(data);
      })
      .catch(() => {
        if (live)
          setError(
            "Не удалось загрузить библиотеку. Проверьте подключение и вход.",
          );
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [root]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof SyntaxError) setError("Неверный формат JSON.");
      else if (e instanceof TypeError)
        setError("Проверьте подключение и кодировку файла (UTF-8).");
      else setError(e instanceof Error ? e.message : "Ошибка запроса");
    } finally {
      setBusy(false);
    }
  }
  function start(entry?: Row, body = "") {
    setError("");
    setNotice("");
    setEditing(entry?.id || "");
    if (entry) {
      const { id, updated, ...values } = entry;
      setDraft(values);
    } else {
      const skill = !!body || kind === "skill";
      setDraft({
        kind: skill ? "skill" : "memory",
        title: body ? skillTitle(body) : "",
        body,
        enabled: !body,
        relevant: skill,
        scope: chatId && scope !== "global" ? "chat" : "global",
      });
    }
  }
  function reset() {
    setQuery("");
    setScope("");
    setDraft(null);
    setError("");
  }
  function upsert(row: Row) {
    setRows((old) => [row, ...old.filter((r) => r.id !== row.id)]);
  }
  function save(entry: Entry) {
    run(async () => {
      upsert(
        await request<Row>(
          editing ? url("/" + editing) : root,
          editing ? "PUT" : "POST",
          entry,
        ),
      );
      reset();
      setKind(entry.kind);
      setNotice("Сохранено");
    });
  }
  function remove(row: Row) {
    if (confirm(`Удалить «${row.title}»? Область: ${scopes[row.scope]}.`))
      run(async () => {
        await request(url("/" + row.id), "DELETE");
        setRows((old) => old.filter((r) => r.id !== row.id));
        setNotice("Запись удалена");
      });
  }
  function download() {
    run(async () => {
      const data = await request(url("/export"));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      a.download = "library.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }
  function upload(input: HTMLInputElement, skill: boolean) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    run(async () => {
      if (file.size > (skill ? 65536 : 42000000))
        throw new Error("Файл слишком большой.");
      const text = new TextDecoder("utf-8", { fatal: true })
        .decode(await file.arrayBuffer())
        .trim();
      if (skill) {
        if (
          !text ||
          !/\.md$/i.test(file.name) ||
          text.includes("\0") ||
          [...text].length > 16000
        )
          throw new Error("Выберите Markdown в UTF-8, от 1 до 16 000 знаков.");
        start(undefined, text);
        return;
      }
      const archive = JSON.parse(text);
      if (archive?.version !== 1 || !Array.isArray(archive.entries))
        throw new Error("Нужен архив библиотеки версии 1.");
      const local = archive.entries.filter(
        (e: Entry) => e?.scope === "chat",
      ).length;
      if (local && !chatId)
        throw new Error("Для импорта локальных записей откройте чат.");
      if (
        !confirm(
          `Добавить записи: общих — ${archive.entries.length - local}, в этот чат — ${local}? Копии не заменяют оригиналы. Включённые записи могут передаваться модели. Используйте только проверенные файлы.`,
        )
      )
        return;
      const data = await request<{ count: number }>(
        url("/import"),
        "POST",
        archive,
      );
      reset();
      setNotice(`Добавлено записей: ${data.count}`);
      setRows(await request<Row[]>(root));
    });
  }
  const needle = query.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      r.kind === kind &&
      (!scope || scope === r.scope) &&
      (!needle || (r.title + "\n" + r.body).toLowerCase().includes(needle)),
  );
  return (
    <div className="lib" aria-busy={busy}>
      {error && <div role="alert">{error}</div>}
      <div role="status">{busy ? "Подождите…" : notice}</div>
      <fieldset disabled={busy}>
        {draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save(draft);
            }}
          >
            <h3>{draft.kind === "skill" ? "Навык" : "Запись памяти"}</h3>
            <label>
              Название
              <input
                autoFocus
                required
                maxLength={120}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              {draft.kind === "skill" ? "Инструкция" : "Что запомнить"} ·{" "}
              {[...draft.body].length} / 16 000
              <textarea
                required
                rows={8}
                maxLength={16000}
                value={draft.body}
                placeholder={
                  draft.kind === "skill"
                    ? "Как готовить еженедельный отчёт…"
                    : "Например: указывай цены в рублях."
                }
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
            </label>
            <label>
              Область действия
              <select
                value={draft.scope}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    scope: e.target.value as Entry["scope"],
                  })
                }
              >
                <option value="global">Во всех чатах</option>
                <option disabled={!chatId} value="chat">
                  Только в этом чате
                </option>
              </select>
            </label>
            <label className="lib-row">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) =>
                  setDraft({ ...draft, enabled: e.target.checked })
                }
              />
              Включить для ответов модели
            </label>
            <label className="lib-row">
              <input
                type="checkbox"
                checked={draft.relevant}
                onChange={(e) =>
                  setDraft({ ...draft, relevant: e.target.checked })
                }
              />
              Только при совпадении слов с запросом
            </label>
            <p>
              Проверьте текст перед включением. Не храните секреты. Код из
              записей не запускается.
            </p>
            <div className="lib-row">
              <button
                type="submit"
                className="primary"
                disabled={!draft.title.trim() || !draft.body.trim()}
              >
                Сохранить
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setError("");
                }}
              >
                Отмена
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="lib-row">
              {(["memory", "skill"] as const).map((k) => (
                <button
                  key={k}
                  aria-pressed={kind === k}
                  onClick={() => {
                    setKind(k);
                    reset();
                    setNotice("");
                  }}
                >
                  {kinds[k]} · {rows.filter((r) => r.kind === k).length}
                </button>
              ))}
              <button className="primary" onClick={() => start()}>
                <Plus />
                Добавить
              </button>
            </div>
            <p>
              {kind === "memory"
                ? "Здесь только ваши записи. Чаты не запоминаются автоматически."
                : "Навыки — текстовые инструкции. Импорт SKILL.md открывает черновик."}{" "}
              Включённые записи могут передаваться модели в пределах лимита
              контекста.
            </p>
            {chatId && kind === "memory" && (
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      "Отправить модели до 12 последних обычных запросов этого чата для извлечения одного предпочтения? Это отдельный платный вызов. Запись сохранится только с вашего согласия.",
                    )
                  )
                    void run(async () => {
                      const r = await request<{ body: string }>(
                        "/api/suggest-memory/" + chatId,
                        "POST",
                      );
                      setEditing("");
                      setDraft({
                        title: "Предпочтение",
                        body: r.body,
                        scope: "chat",
                        enabled: true,
                        relevant: false,
                        kind: "memory",
                      });
                    });
                }}
              >
                Предложить запись из диалога
              </button>
            )}
            <div className="lib-search">
              <input
                type="search"
                aria-label="Поиск по названию и тексту"
                placeholder="Поиск по названию и тексту"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select
                aria-label="Область"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              >
                <option value="">Все области</option>
                <option value="global">Все чаты</option>
                {chatId && <option value="chat">Этот чат</option>}
              </select>
            </div>
            <div className="lib-list">
              {!busy && !error && !shown.length && (
                <p>
                  {query || scope
                    ? "Ничего не найдено"
                    : "Здесь пока нет записей"}
                </p>
              )}
              {shown.map((row) => (
                <div className="lib-item" key={row.id}>
                  <div className="lib-row">
                    <span>
                      {scopes[row.scope]} ·{" "}
                      {row.relevant ? "По словам" : "Без фильтра"}
                    </span>
                    <button
                      aria-pressed={row.enabled}
                      aria-label={"Использовать: " + row.title}
                      onClick={() =>
                        run(async () =>
                          upsert(
                            await request<Row>(url("/" + row.id), "PATCH", {
                              enabled: !row.enabled,
                            }),
                          ),
                        )
                      }
                    >
                      {row.enabled ? "Вкл." : "Выкл."}
                    </button>
                    <button
                      aria-label={"Изменить: " + row.title}
                      onClick={() => start(row)}
                    >
                      <Pencil />
                    </button>
                    <button
                      aria-label={"Удалить: " + row.title}
                      onClick={() => remove(row)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <button className="lib-open" onClick={() => start(row)}>
                    <span>{row.title}</span>
                    <small>{row.body.slice(0, 220)}</small>
                  </button>
                </div>
              ))}
            </div>
            <input
              hidden
              ref={md}
              type="file"
              accept=".md"
              onChange={(e) => upload(e.target, true)}
            />
            <input
              hidden
              ref={json}
              type="file"
              accept=".json"
              onChange={(e) => upload(e.target, false)}
            />
            <div className="lib-row">
              <button onClick={() => md.current?.click()}>
                <FilePlus2 />
                SKILL.md
              </button>
              <button onClick={() => json.current?.click()}>
                <Upload />
                Импорт JSON
              </button>
              <button onClick={download}>
                <Download />
                Экспорт JSON
              </button>
            </div>
            <p>
              Экспорт: память и навыки, общие{chatId ? " и из этого чата" : ""},
              без фильтров.
            </p>
          </>
        )}
      </fieldset>
    </div>
  );
}

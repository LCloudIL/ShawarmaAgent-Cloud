import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Download,
  FileText,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import "./Bundles.css";

type Resource = { name: string; text: string };
type Package = { format: "pebble-skill-1"; title: string; files: Resource[] };
type Row = {
  id: string;
  head: number;
  title: string;
  created: string;
  count: number;
  published: number | null;
  enabled: boolean;
  detached: boolean;
};
type Detail = Row & {
  revision: number;
  package: Package;
  history: {
    revision: number;
    title: string;
    created: string;
    restored_from: number | null;
  }[];
};
const stamp = (date: string) =>
  new Date(date).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  });
const state = (r: Row) =>
  r.detached
    ? "Копия отвязана"
    : r.published
      ? `${r.enabled ? "Включена" : "Выключена"} v${r.published}`
      : "Не включён";

export default function Bundles({ chatId }: { chatId: string }) {
  return chatId ? (
    <Panel key={chatId} chatId={chatId} />
  ) : (
    <p>Для работы с пакетами откройте или создайте чат.</p>
  );
}

function Panel({ chatId }: { chatId: string }) {
  const [rows, setRows] = useState<Row[]>([]),
    [view, setView] = useState<Detail | null>(null),
    [draft, setDraft] = useState<Package | null>(null);
  const [busy, setBusy] = useState(true),
    [issue, setIssue] = useState(""),
    [notice, setNotice] = useState(""),
    [query, setQuery] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const root = "/api/bundles",
    params = "?chat_id=" + encodeURIComponent(chatId);
  async function request<T>(
    path = "",
    method = "GET",
    body?: string,
    extra = "",
  ): Promise<T> {
    const r = await fetch(root + path + params + extra, {
      method,
      body,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });
    if (!r.ok) {
      const msg = (await r.json().catch(() => null))?.detail;
      throw Error(
        typeof msg === "string" ? msg : "Не удалось обработать запрос.",
      );
    }
    return r.status === 204 ? (undefined as T) : r.json();
  }
  useEffect(() => {
    let live = true;
    request<Row[]>()
      .then((list) => {
        if (live) setRows(list);
      })
      .catch(() => {
        if (live)
          setIssue("Не удалось открыть список. Проверьте подключение и вход.");
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [chatId]);
  function clear() {
    setIssue("");
    setNotice("");
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    clear();
    try {
      await fn();
    } catch (e) {
      setIssue(
        e instanceof TypeError
          ? "Проверьте соединение и кодировку файла (UTF-8)."
          : e instanceof Error
            ? e.message
            : "Ошибка запроса.",
      );
    } finally {
      setBusy(false);
    }
  }
  function show(d: Detail, msg = "") {
    setView(d);
    setDraft(null);
    setNotice(msg);
    setRows((old) =>
      [d, ...old.filter((x) => x.id !== d.id)].sort((a, b) =>
        b.created.localeCompare(a.created),
      ),
    );
  }
  function open(r: Row, revision?: number) {
    run(async () =>
      show(
        await request<Detail>(
          "/" + r.id,
          "GET",
          undefined,
          revision ? "&revision=" + revision : "",
        ),
      ),
    );
  }
  function back() {
    clear();
    setDraft(null);
    setView(null);
    run(async () => setRows(await request<Row[]>()));
  }
  const path = view ? "/" + view.id : "",
    base = view ? "&base=" + view.head : "";
  function save() {
    if (draft)
      run(async () =>
        show(
          await request<Detail>(
            path,
            view ? "PUT" : "POST",
            JSON.stringify(draft),
            base,
          ),
          "Версия сохранена. Библиотека не изменилась.",
        ),
      );
  }
  function action(name: string, prompt: string) {
    if (!view || !confirm(prompt)) return;
    run(async () => {
      if (name === "delete") {
        await request(path, "DELETE", undefined, base);
        setRows((old) => old.filter((x) => x.id !== view.id));
        setView(null);
        setNotice("Пакет удалён.");
        return;
      }
      show(
        await request<Detail>(
          path + "/" + name,
          "POST",
          undefined,
          base + (name === "rollback" ? "&revision=" + view.revision : ""),
        ),
        name === "rollback"
          ? "Создана новая версия. Библиотека не изменилась."
          : name === "activate"
            ? "Версия включена для этого чата."
            : "Копия выключена.",
      );
    });
  }
  function download(d: Detail) {
    run(async () => {
      const doc = await request<Package>(
        path + "/export",
        "GET",
        undefined,
        "&revision=" + d.revision,
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }),
      );
      a.download = `skill-${d.id.slice(0, 8)}-v${d.revision}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }
  function patch(i: number, changes: Partial<Resource>) {
    if (draft)
      setDraft({
        ...draft,
        files: draft.files.map((f, n) => (n === i ? { ...f, ...changes } : f)),
      });
  }
  function load(input: HTMLInputElement, i?: number) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    run(async () => {
      if (file.size > 131072) throw Error("Файл больше 128 КиБ.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      if (i === undefined) {
        if (!/\.json$/i.test(file.name)) throw Error("Выберите файл JSON.");
        setQuery("");
        show(
          await request<Detail>("/import", "POST", text),
          "Добавлен новый пакет. Проверьте текст перед включением.",
        );
        return;
      }
      if (
        !(i ? /\.(md|txt)$/ : /\.md$/i).test(file.name) ||
        [...text].length > (i ? 4000 : 8000) ||
        text.includes("\0")
      )
        throw Error("Проверьте расширение, текст и размер файла.");
      patch(i, { name: i ? "references/" + file.name : "SKILL.md", text });
    });
  }
  const shown = rows.filter((r) =>
    r.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const size = draft
    ? [
        ...draft.files
          .map((f) => "## " + f.name + "\n" + f.text)
          .join("\n\n")
          .trim(),
      ].length
    : 0;
  return (
    <div className="bundles" aria-busy={busy}>
      {issue && <div role="alert">{issue}</div>}
      <div role="status">{busy ? "Подождите…" : notice}</div>
      <fieldset disabled={busy}>
        {draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <h3>
              {view ? "Новая версия" : "Новый пакет"} ·{" "}
              {size.toLocaleString("ru-RU")} / 9 000
            </h3>
            <label>
              Название
              <input
                required
                autoFocus
                maxLength={120}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            {draft.files.map((f, i) => (
              <div className="bnFile" key={i}>
                <div className="bnBar">
                  <b>{i ? "references/" : "SKILL.md"}</b>
                  {i > 0 && (
                    <input
                      aria-label={"Имя файла " + i}
                      value={f.name.slice(11)}
                      required
                      maxLength={64}
                      pattern={"[A-Za-z0-9_\\-]{1,60}\\.(md|txt)"}
                      title="1–60 символов: латиница, цифры, _ или - и расширение .md или .txt"
                      onChange={(e) =>
                        patch(i, { name: "references/" + e.target.value })
                      }
                    />
                  )}
                  <label className="bnUpload">
                    <Upload />
                    Из файла
                    <input
                      type="file"
                      accept={i ? ".md,.txt" : ".md"}
                      onChange={(e) => load(e.target, i)}
                    />
                  </label>
                  {i > 0 && (
                    <button
                      type="button"
                      aria-label={"Удалить файл " + i}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          files: draft.files.filter((_, n) => n !== i),
                        })
                      }
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
                <label>
                  {i ? "Справочный текст" : "Инструкция"} · {[...f.text].length}{" "}
                  / {i ? "4 000" : "8 000"}
                  <textarea
                    rows={i ? 4 : 7}
                    required
                    value={f.text}
                    onChange={(e) => patch(i, { text: e.target.value })}
                  />
                </label>
              </div>
            ))}
            <p>
              До восьми файлов .md или .txt. В имени — латиница, цифры, _ и -.
              Сохранение не включает навык.
            </p>
            <div className="bnBar">
              <button
                type="button"
                disabled={draft.files.length >= 9}
                onClick={() =>
                  setDraft({
                    ...draft,
                    files: [...draft.files, { name: "references/", text: "" }],
                  })
                }
              >
                <Plus />
                Справка
              </button>
              <button
                type="button"
                onClick={() => {
                  clear();
                  setDraft(null);
                }}
              >
                Отмена
              </button>
              <button
                className="primary"
                disabled={
                  size > 9000 ||
                  !draft.title.trim() ||
                  draft.files.some(
                    (f, i) =>
                      !f.text.trim() || [...f.text].length > (i ? 4000 : 8000),
                  )
                }
              >
                Сохранить
              </button>
            </div>
          </form>
        ) : view ? (
          <>
            <div className="bnBar">
              <button onClick={back}>
                <ArrowLeft />
                Все пакеты
              </button>
              <b>{state(view)}</b>
            </div>
            <h3>{view.package.title}</h3>
            <label>
              История версий
              <select
                value={view.revision}
                onChange={(e) => open(view, Number(e.target.value))}
              >
                {view.history.map((h) => (
                  <option key={h.revision} value={h.revision}>
                    v{h.revision}
                    {h.revision === view.head ? " · текущая" : ""}
                    {h.restored_from ? " · из v" + h.restored_from : ""} ·{" "}
                    {stamp(h.created)} · {h.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="bnBar">
              {view.revision === view.head ? (
                <button
                  onClick={() => {
                    clear();
                    setDraft(view.package);
                  }}
                >
                  Изменить
                </button>
              ) : (
                <button
                  onClick={() =>
                    action(
                      "rollback",
                      `Создать новую версию из v${view.revision}? Библиотека не изменится.`,
                    )
                  }
                >
                  Восстановить v{view.revision}
                </button>
              )}
              <button onClick={() => download(view)}>
                <Download />
                JSON · v{view.revision}
              </button>
            </div>
            {view.package.files.map((f) => (
              <div key={f.name} className="bnFile">
                <b>{f.name}</b>
                <pre>{f.text}</pre>
              </div>
            ))}
            {view.detached && (
              <p>
                Копия изменена или удалена в библиотеке. Проверьте её отдельно:
                при включении создаётся новая запись.
              </p>
            )}
            <p>
              Только для этого чата. Проверьте все файлы: включённая версия
              может передаваться модели при совпадении с запросом. Изменения и
              откат не обновляют копию автоматически.
            </p>
            <div className="bnBar">
              {view.revision === view.head &&
                (!view.enabled || view.head !== view.published) && (
                  <button
                    className="primary"
                    onClick={() =>
                      action(
                        "activate",
                        `Включить v${view.head} в библиотеке этого чата? Все файлы могут передаваться модели. Изменённые вручную копии останутся отдельно.`,
                      )
                    }
                  >
                    Включить v{view.head}
                  </button>
                )}
              {view.enabled && (
                <button
                  onClick={() =>
                    action(
                      "deactivate",
                      `Выключить v${view.published} в библиотеке?`,
                    )
                  }
                >
                  Выключить v{view.published}
                </button>
              )}
              <button
                onClick={() =>
                  action(
                    "delete",
                    "Удалить весь пакет, историю и связанную копию из библиотеки? Изменённые вручную записи останутся.",
                  )
                }
              >
                <Trash2 />
                Удалить пакет
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="bnBar">
              <button
                className="primary"
                onClick={() => {
                  clear();
                  setQuery("");
                  setDraft({
                    format: "pebble-skill-1",
                    title: "",
                    files: [{ name: "SKILL.md", text: "" }],
                  });
                }}
              >
                <Plus />
                Новый пакет
              </button>
              <button onClick={() => upload.current?.click()}>
                <Upload />
                Импорт JSON
              </button>
              <input
                hidden
                ref={upload}
                type="file"
                accept=".json"
                onChange={(e) => load(e.target)}
              />
            </div>
            <p>
              SKILL.md и справочные файлы для этого чата. Импорт добавляет
              отдельный пакет без включения. Только текст, без запуска кода.
            </p>
            <input
              type="search"
              aria-label="Поиск пакетов"
              placeholder="Поиск по названию"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!busy && !shown.length && (
              <p>{query ? "Нет совпадений." : "Здесь пока нет пакетов."}</p>
            )}
            {shown.map((r) => (
              <button className="bnItem" key={r.id} onClick={() => open(r)}>
                <FileText />
                <span>
                  {r.title}
                  <small>
                    v{r.head} · файлов: {r.count} · {stamp(r.created)}
                  </small>
                </span>
                <b>{state(r)}</b>
                <ChevronRight />
              </button>
            ))}
            {issue && <button onClick={back}>Обновить список</button>}
          </>
        )}
      </fieldset>
    </div>
  );
}

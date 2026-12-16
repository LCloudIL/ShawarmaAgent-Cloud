import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Copy,
  Download,
  FilePlus2,
  FileText,
  FlaskConical,
  FolderPlus,
  FolderOpen,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Undo2,
} from "lucide-react";
import "./Drive.css";

type Chat = { id: string; title: string };
type Entry = { id: string; name: string; rev: string };
type Folder = Entry & { parent: string | null; watch?: string | null };
type Branch = Folder & { trail: Folder[]; path: string };
type Doc = Entry & {
  folder: string | null;
  size: number;
  date: string;
  linked: boolean;
  matches: boolean;
};
type List = {
  max_depth: number;
  folders: Folder[];
  files: Doc[];
  trash: Doc[];
  lab: { version: number; files: { name: string; size: number }[] };
};
type Detail = {
  name: string;
  rev: string;
  text: string;
  editable: boolean;
  preview_size: number;
  history: { id: string; date: string; size: number }[];
};
type Mode =
  | "list"
  | "read"
  | "new"
  | "move"
  | "copy"
  | "export"
  | "import"
  | "restore"
  | "folder"
  | "rename";
const enc = encodeURIComponent;
const root = (id: string) => "/api/drive/" + enc(id);
const size = (n: number) =>
  n < 1024
    ? n + " Б"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " КиБ"
      : (n / 1048576).toFixed(1) + " МиБ";
const date = (s: string) =>
  new Date(s).toLocaleString("ru", { dateStyle: "short", timeStyle: "short" });
const allowed = /\.(?:txt|csv|json|md|pdf|docx|xlsx)$/i;
// The server orders siblings by name. Traverse only the current chat’s roots.
function tree(folders: Folder[]) {
  const nodes: Branch[] = [];
  function visit(parent: string | null, ancestors: Folder[]) {
    for (const f of folders) {
      if ((f.parent ?? null) !== parent) continue;
      const trail = [...ancestors, f];
      nodes.push({ ...f, trail, path: trail.map((a) => a.name).join(" / ") });
      visit(f.id, trail);
    }
  }
  visit(null, []);
  return nodes;
}
function badge(f: Folder) {
  return !f.watch ? "" : f.watch === "agent" ? " · ИИ" : " · Авто";
}
function warning(f: Branch) {
  return `Автопилот «${f.path}»: ${f.watch === "agent" ? "текст может быть отправлен выбранной модели" : f.watch === "csv" ? "расчёт CSV в Linux" : "извлечение текста без ИИ"}. Подпапки не отслеживаются этим правилом.`;
}
async function request<T>(
  url: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const form = body instanceof FormData;
  const r = await fetch(url, {
    method,
    cache: "no-store",
    signal,
    headers: body && !form ? { "Content-Type": "application/json" } : undefined,
    body: form ? body : JSON.stringify(body),
  });
  const payload = await r.json().catch(() => null);
  if (!r.ok || !payload)
    throw Error(
      typeof payload?.detail === "string"
        ? payload.detail
        : "Проверьте имя, размер файла и доступ к чату.",
    );
  return payload;
}
function error(e: unknown) {
  return e instanceof TypeError
    ? "Нет связи с сервером. Проверьте подключение."
    : e instanceof Error
      ? e.message
      : "Не удалось открыть файлы.";
}
export default function Drive({ chatId }: { chatId: string }) {
  return chatId ? (
    <Manager key={chatId} cid={chatId} />
  ) : (
    <p>Создайте или выберите чат, чтобы открыть его файлы.</p>
  );
}
function Manager({ cid }: { cid: string }) {
  const url = root(cid),
    uploads = "/api/spaces/chats/" + enc(cid) + "/files";
  const [data, setData] = useState<List>();
  const [chats, setChats] = useState<Chat[]>([]);
  const [view, viewAs] = useState("all");
  const [term, search] = useState("");
  const [mode, show] = useState<Mode>("list");
  const [loading, load] = useState(true),
    [busy, wait] = useState(false);
  const [issue, warn] = useState(""),
    [notice, tell] = useState("");
  const [tick, refresh] = useState(0);
  const [file, pick] = useState<Doc>();
  const [detail, display] = useState<Detail>();
  const [name, rename] = useState(""),
    [text, write] = useState(""),
    [version, choose] = useState("");
  const [target, sendTo] = useState(cid),
    [folders, options] = useState<Folder[]>([]),
    [folder, put] = useState("");
  const [preview, asText] = useState(false),
    [source, take] = useState("");
  const trash = view === "trash",
    nodes = tree(data?.folders || []),
    current = nodes.find((f) => f.id === view),
    children =
      trash || term.trim()
        ? []
        : nodes.filter((f) => (f.parent ?? null) === (current?.id ?? null));
  const path = url + "/files/" + enc(file?.id || "");
  const selected = trash
    ? data?.trash
    : data?.files.filter(
        (f) => view === "all" || (f.folder || "root") === view,
      );
  const rows = selected?.filter((f) => f.matches) || [];
  const isFolder = mode === "folder" || mode === "rename";
  const transfer = mode === "move" || mode === "copy";
  const choices = transfer ? tree(folders) : nodes;
  const destinationId =
    mode === "read" || mode === "restore" ? file?.folder : folder;
  const targetFolder = choices.find((f) => f.id === destinationId);
  const depthLimit = data?.max_depth ?? 8;
  const subtree =
    mode === "rename" && current
      ? nodes.filter((n) => n.trail.some((a) => a.id === current.id))
      : [];
  const height =
    current && subtree.length
      ? Math.max(...subtree.map((n) => n.trail.length)) -
        current.trail.length +
        1
      : 1;
  const dirty =
    mode === "new"
      ? !!text
      : mode === "read" && !version && text !== detail?.text;
  useEffect(() => {
    const controller = new AbortController(),
      signal = controller.signal;
    load(true);
    const timer = setTimeout(
      async () => {
        try {
          const d = await request<List>(
            url + "?term=" + enc(term.trim()),
            "GET",
            undefined,
            signal,
          );
          if (signal.aborted) return;
          setData(d);
          viewAs((v) =>
            ["all", "trash", "root"].includes(v) ||
            d.folders.some((f) => f.id === v)
              ? v
              : "all",
          );
        } catch (e) {
          if (!signal.aborted) warn(error(e));
        } finally {
          if (!signal.aborted) load(false);
        }
      },
      term ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, term, tick]);
  async function work(action: () => Promise<void>) {
    wait(true);
    warn("");
    tell("");
    try {
      await action();
    } catch (e) {
      warn(error(e));
    } finally {
      wait(false);
    }
  }
  function panel(m: Mode) {
    show(m);
    warn("");
    tell("");
  }
  function browse(id: string) {
    viewAs(id);
    search("");
    panel("list");
  }
  function back() {
    if (!dirty || confirm("Закрыть без сохранения изменений?")) panel("list");
  }
  function done(message: string, v = view) {
    panel("list");
    tell(message);
    viewAs(v);
    search("");
    refresh((t) => t + 1);
  }
  async function change(
    suffix: string,
    method: string,
    body: unknown,
    message: string,
    v = view,
  ) {
    await request(url + suffix, method, body);
    done(message, v);
  }
  function open(d: Doc) {
    void work(async () => {
      const info = await request<Detail>(url + "/files/" + enc(d.id));
      if (d.rev !== info.rev) throw Error("Файл изменился. Обновите список.");
      pick(d);
      display(info);
      write(info.text);
      choose("");
      panel("read");
    });
  }
  function history(id: string) {
    if (dirty && !confirm("Открыть версию без сохранения изменений?")) return;
    void work(async () => {
      const old = id
        ? await request<Detail>(path + "?version=" + enc(id))
        : detail!;
      if (old.rev !== detail?.rev)
        throw Error("Обновите список и откройте файл заново.");
      choose(id);
      write(old.text);
    });
  }
  function destination(m: "move" | "copy") {
    void work(async () => {
      const list = await request<{ chats: Chat[] }>("/api/spaces");
      setChats(list.chats);
      sendTo(cid);
      options(data!.folders);
      put(file!.folder || "");
      rename(file!.name);
      panel(m);
    });
  }
  function labName(d: Doc, txt: boolean) {
    const base =
      d.name
        .replace(/\.[^.]+$/, "")
        .replace(/[^a-zA-Z0-9а-яА-ЯёЁіІїЇєЄґҐ_-]+/g, "_")
        .replace(/^[-_]+/, "")
        .slice(0, 55) || "file";
    return base + (txt ? ".txt" : d.name.slice(d.name.lastIndexOf(".")));
  }
  function startImport(s: string) {
    take(s);
    rename(allowed.test(s) ? s : s + ".txt");
  }
  function remove(d: Doc) {
    if (
      !confirm(
        trash
          ? `Удалить «${d.name}» и все версии навсегда?`
          : `Переместить «${d.name}» в корзину? Выбранная цитата отключится.`,
      )
    )
      return;
    void work(() =>
      change(
        (trash ? "/trash/" : "/files/") + enc(d.id) + "?rev=" + enc(d.rev),
        "DELETE",
        undefined,
        trash ? "Файл удалён навсегда." : "Файл перемещён в корзину.",
      ),
    );
  }
  function upload(file: File) {
    void work(async () => {
      if (!file.size || file.size > 5242880 || !allowed.test(file.name))
        throw Error("Выберите поддерживаемый документ до 5 МиБ.");
      const body = new FormData();
      body.append("file", file);
      await request(uploads, "POST", body);
      done("Файл загружен без папки. Откройте его, чтобы переместить.", "root");
    });
  }
  function save() {
    if (
      !isFolder &&
      mode !== "export" &&
      targetFolder?.watch === "agent" &&
      !confirm(
        `Для папки «${targetFolder.path}» настроена отправка текста в ИИ. Продолжить?`,
      )
    )
      return;
    if (
      mode === "read" &&
      version &&
      !confirm(
        "Заменить текущий текст этой версией? Текущий текст останется в истории.",
      )
    )
      return;
    void work(async () => {
      const dest = { name, folder: folder || null },
        rev = file?.rev,
        id = "/files/" + enc(file?.id || "");
      switch (mode) {
        case "folder": {
          const created = await request<{ id: string }>(
            url + "/folders",
            "POST",
            { name, parent: folder || null },
          );
          done("Папка создана.", created.id);
          return;
        }
        case "rename":
          return change(
            "/folders/" + current!.id,
            "PATCH",
            { name, parent: folder || null, rev: current!.rev },
            "Изменения папки сохранены.",
          );
        case "new":
          return change(
            "/files",
            "POST",
            { ...dest, text },
            "Файл создан.",
            folder || "root",
          );
        case "read":
          return version
            ? change(
                id + "/versions/" + enc(version),
                "POST",
                { rev },
                "Версия восстановлена.",
              )
            : change(id, "PUT", { rev, text }, "Изменения сохранены.");
        case "move":
        case "copy":
          return change(
            id + (mode === "copy" ? "/copy" : ""),
            mode === "copy" ? "POST" : "PATCH",
            { ...dest, rev, chat: target },
            mode === "copy" ? "Копия создана." : "Изменения сохранены.",
            target === cid ? folder || "root" : view,
          );
        case "export": {
          const result = await request<{ truncated: boolean }>(
            path + "/lab",
            "POST",
            { name, rev, version: data!.lab.version, preview },
          );
          done(
            result.truncated
              ? "Начало текста (до 64 КиБ) скопировано в лабораторию."
              : "Копия создана в лаборатории.",
          );
          return;
        }
        case "import":
          return change(
            "/lab",
            "POST",
            { ...dest, source, version: data!.lab.version },
            "Копия из лаборатории создана.",
            folder || "root",
          );
        case "restore":
          return change(
            "/trash/" + enc(file!.id),
            "POST",
            { name, rev },
            "Файл восстановлен без цитаты.",
            "all",
          );
      }
    });
  }
  const labels = {
    list: "Файлы",
    new: "Новый текст",
    read: "Файл",
    move: "Имя и расположение",
    copy: "Копировать файл",
    import: "Из лаборатории",
    export: "В лабораторию",
    restore: "Восстановить файл",
    folder: "Новая папка",
    rename: "Имя и расположение папки",
  };
  const buttons = {
    list: "",
    new: "Создать",
    read: version ? "Восстановить версию" : "Сохранить",
    move: "Применить",
    copy: "Копировать",
    import: "Копировать",
    export: "Копировать",
    restore: "Восстановить",
    folder: "Создать",
    rename: "Сохранить",
  };
  const bytes =
    mode === "new" || mode === "read"
      ? new TextEncoder().encode(text).length
      : 0;
  const writing =
    mode === "new" || (mode === "read" && detail?.editable && !version);
  const download = (d: Doc) => (
    <a
      title={"Скачать " + d.name}
      aria-label={"Скачать " + d.name}
      href={uploads + "/" + enc(d.id) + "?download=true"}
      download
    >
      <Download />
    </a>
  );
  return (
    <div className="drive" aria-busy={busy || loading}>
      {issue && <p role="alert">{issue}</p>}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy}>
        {mode === "list" ? (
          <>
            <div className="dvLine">
              <label className="dvFind">
                <Search />
                <input
                  type="search"
                  aria-label="Поиск файлов"
                  placeholder="Имя или текст"
                  value={term}
                  maxLength={160}
                  onChange={(e) => {
                    search(e.target.value);
                    warn("");
                    tell("");
                  }}
                />
              </label>
              <button
                title="Обновить список"
                aria-label="Обновить список"
                onClick={() => {
                  warn("");
                  tell("");
                  refresh((t) => t + 1);
                }}
              >
                <RefreshCw />
              </button>
            </div>
            {data && (
              <>
                <div className="dvLine">
                  <select
                    className="dvGrow"
                    aria-label="Папка"
                    value={view}
                    onChange={(e) => browse(e.target.value)}
                  >
                    <option value="all">
                      Все файлы · {data.files.length}/20
                    </option>
                    <option value="root">
                      Корень · {data.files.filter((f) => !f.folder).length}
                    </option>
                    {nodes.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.path}
                        {badge(f)} ·{" "}
                        {data.files.filter((d) => d.folder === f.id).length}
                      </option>
                    ))}
                    <option value="trash">Корзина · {data.trash.length}</option>
                  </select>
                  {current && (
                    <>
                      <button
                        title="Переименовать или переместить папку"
                        disabled={loading}
                        onClick={() => {
                          put(current.parent || "");
                          rename(current.name);
                          panel("rename");
                        }}
                      >
                        <Pencil />
                      </button>
                      <button
                        title="Удалить пустую папку"
                        onClick={() => {
                          if (
                            confirm(
                              `Удалить пустую папку «${current.path}»?${current.watch ? " Автопилот перестанет отслеживать эту папку." : ""}`,
                            )
                          )
                            void work(() =>
                              change(
                                "/folders/" +
                                  current.id +
                                  "?rev=" +
                                  current.rev,
                                "DELETE",
                                undefined,
                                "Папка удалена.",
                                current.parent || "root",
                              ),
                            );
                        }}
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => {
                      viewAs(trash ? "all" : "trash");
                      search("");
                      tell("");
                      warn("");
                    }}
                  >
                    {trash ? (
                      <>
                        <FolderOpen />
                        Все файлы
                      </>
                    ) : (
                      <>
                        <Trash2 />
                        Корзина · {data.trash.length}
                      </>
                    )}
                  </button>
                </div>
                {current && (
                  <div
                    role="navigation"
                    className="dvCrumbs dvLine"
                    aria-label="Путь к папке"
                  >
                    <button onClick={() => browse("root")}>Корень</button>
                    {current.trail.map((a) => (
                      <span key={a.id}>
                        <span aria-hidden="true">/</span>
                        {a.id === current.id ? (
                          <strong aria-current="page">{a.name}</strong>
                        ) : (
                          <button onClick={() => browse(a.id)}>{a.name}</button>
                        )}
                      </span>
                    ))}
                  </div>
                )}
                {current?.watch && (
                  <small className="dvWatch">{warning(current)}</small>
                )}
                {trash ? (
                  <small>
                    Здесь файлы не участвуют в чате. Автоочистки нет. Удаление
                    из корзины необратимо, включая версии.
                  </small>
                ) : (
                  <>
                    <div className="dvLine">
                      <button
                        className="primary"
                        onClick={() => {
                          write("");
                          rename("Заметка.txt");
                          put(current?.id || "");
                          panel("new");
                        }}
                      >
                        <FilePlus2 />
                        Текст
                      </button>
                      <label className="dvUpload">
                        <Upload />
                        Загрузить
                        <input
                          type="file"
                          accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) upload(f);
                          }}
                        />
                      </label>
                      <button
                        onClick={() => {
                          rename("");
                          put(current?.id || "");
                          panel("folder");
                        }}
                      >
                        <FolderPlus />
                        Папка
                      </button>
                      <button
                        onClick={() => {
                          startImport(data.lab.files[0]?.name || "");
                          put(current?.id || "");
                          panel("import");
                        }}
                      >
                        <FlaskConical />
                        Из лаборатории
                      </button>
                    </div>
                    <small>
                      PDF, DOCX, XLSX, TXT, MD, CSV и JSON до 5 МиБ. Загрузка —
                      без папки. Поиск — по имени и предварительному просмотру.
                    </small>
                  </>
                )}
                {!loading && (
                  <div className="dvRows">
                    {children.length > 0 && (
                      <div className="dvFolders">
                        {children.map((child) => (
                          <button
                            key={child.id}
                            onClick={() => browse(child.id)}
                          >
                            <FolderOpen />
                            <span>
                              {child.name}
                              {badge(child)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {rows.map((d) => (
                      <div className="dvRow" key={d.id}>
                        <button
                          className="dvGrow"
                          onClick={() => {
                            if (trash) {
                              pick(d);
                              rename(d.name);
                              panel("restore");
                            } else open(d);
                          }}
                        >
                          {trash ? <Undo2 /> : <FileText />}
                          <span>
                            {d.name}
                            <small>
                              {size(d.size)} · {date(d.date)} ·{" "}
                              {nodes.find((f) => f.id === d.folder)?.path ||
                                "Без папки"}
                              {d.linked ? " · Есть цитата" : ""}
                            </small>
                          </span>
                        </button>
                        {trash ? (
                          <button
                            onClick={() => {
                              pick(d);
                              rename(d.name);
                              panel("restore");
                            }}
                          >
                            Вернуть
                          </button>
                        ) : (
                          download(d)
                        )}
                        <button
                          title={trash ? "Удалить навсегда" : "В корзину"}
                          aria-label={
                            (trash ? "Удалить навсегда: " : "В корзину: ") +
                            d.name
                          }
                          onClick={() => remove(d)}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    ))}
                    {!rows.length && !children.length && (
                      <p className="dvEmpty">
                        {term
                          ? "Совпадений нет. Измените запрос или папку."
                          : trash
                            ? "Корзина пуста."
                            : current
                              ? "В этой папке пока нет файлов. Создайте текст или переместите сюда документ."
                              : "Пока нет файлов. Создайте заметку, загрузите документ или скопируйте результат лаборатории."}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {loading && <p role="status">Загружаем файлы…</p>}
          </>
        ) : (
          <>
            <div className="dvLine">
              <button onClick={back}>
                <ArrowLeft />К списку
              </button>
              <strong className="dvGrow">
                {mode === "read" ? file?.name : labels[mode]}
              </strong>
              {mode === "read" && !version && file && download(file)}
            </div>
            {mode === "read" && detail && file && (
              <>
                <div className="dvLine">
                  <button
                    onClick={() => destination("move")}
                    disabled={dirty || !!version}
                  >
                    <Pencil />
                    Имя и папка
                  </button>
                  <button
                    onClick={() => destination("copy")}
                    disabled={dirty || !!version}
                  >
                    <Copy />
                    Копировать
                  </button>
                  <button
                    disabled={dirty || !!version}
                    onClick={() => {
                      const txt = file.size > 65536;
                      asText(txt);
                      rename(labName(file, txt));
                      panel("export");
                    }}
                  >
                    <FlaskConical />В лабораторию
                  </button>
                </div>
                {detail.history.length > 0 && (
                  <select
                    aria-label="История версий"
                    value={version}
                    onChange={(e) => history(e.target.value)}
                  >
                    <option value="">Текущая версия</option>
                    {detail.history.map((v, i) => (
                      <option key={v.id} value={v.id}>
                        −{i + 1} · {date(v.date)} · {size(v.size)}
                      </option>
                    ))}
                  </select>
                )}
                <small>
                  {detail.editable
                    ? "Сохраняются 5 предыдущих версий. Изменение текста отключит цитату."
                    : "Только просмотр: до 100 000 символов. Для полного файла скачайте оригинал."}
                </small>
              </>
            )}
            {mode === "import" &&
              (data!.lab.files.length ? (
                <label>
                  Сохранённый файл лаборатории
                  <select
                    value={source}
                    onChange={(e) => startImport(e.target.value)}
                  >
                    {data!.lab.files.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.name} · {size(f.size)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="dvEmpty">
                  В лаборатории нет файлов. Сначала сохраните результат в её
                  рабочей области.
                </p>
              ))}
            {mode === "export" && file && (
              <>
                <select
                  aria-label="Содержимое копии"
                  value={preview ? "txt" : "original"}
                  onChange={(e) => {
                    const txt = e.target.value === "txt";
                    asText(txt);
                    rename(labName(file, txt));
                  }}
                >
                  <option value="original" disabled={file.size > 65536}>
                    Оригинал · {size(file.size)}
                  </option>
                  <option value="txt">Текст просмотра · до 64 КиБ</option>
                </select>
                {preview && detail && (
                  <small>
                    {detail.preview_size > 65536
                      ? "Будет скопировано только начало текста — до 64 КиБ."
                      : detail.preview_size
                        ? "Размер текста: " + size(detail.preview_size)
                        : "Текста для копирования нет. Сначала распознайте документ."}
                  </small>
                )}
                <small>
                  Копия в лаборатории этого чата без запуска кода. Имя до 64
                  символов: буквы, цифры, дефис, точка и подчёркивание. Лимит —
                  16 файлов и 256 КиБ.
                </small>
              </>
            )}
            {mode !== "read" && (mode !== "import" || source) && (
              <label>
                {isFolder ? "Название папки" : "Имя с расширением"}
                <input
                  value={name}
                  maxLength={isFolder ? 60 : mode === "export" ? 64 : 120}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
            )}
            {transfer && (
              <>
                <label>
                  Чат
                  <select
                    value={target}
                    onChange={(e) => {
                      const chat = e.target.value;
                      void work(async () => {
                        const d =
                          chat === cid
                            ? data!
                            : await request<List>(root(chat));
                        options(d.folders);
                        sendTo(chat);
                        put("");
                      });
                    }}
                  >
                    {chats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} ·{" "}
                        {c.id === cid ? "текущий" : c.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  {mode === "copy"
                    ? "Копируется только текущая версия без цитаты."
                    : "При переносе в другой чат версии сохранятся, а цитата отключится."}
                </small>
              </>
            )}
            {(isFolder ||
              transfer ||
              mode === "new" ||
              (mode === "import" && source)) && (
              <label>
                {isFolder ? "Родительская папка" : "Папка"}
                <select value={folder} onChange={(e) => put(e.target.value)}>
                  <option value="">{isFolder ? "Корень" : "Без папки"}</option>
                  {choices.map((f) => (
                    <option
                      key={f.id}
                      value={f.id}
                      disabled={
                        isFolder &&
                        (subtree.includes(f) ||
                          f.trail.length + height > depthLimit)
                      }
                    >
                      {f.path}
                      {badge(f)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isFolder && (
              <small>
                До 32 папок в чате и {depthLimit} уровней вложенности.
                {mode === "rename" &&
                  " Файлы и вложенные папки переместятся вместе с папкой."}
                {targetFolder?.watch &&
                  " Правило родительской папки не распространяется на подпапки."}
              </small>
            )}
            {subtree.some((f) => f.watch) && (
              <small className="dvWatch">
                Активные правила автопилота сохранятся после переноса или
                переименования:{" "}
                {subtree
                  .filter((f) => f.watch)
                  .map((f) => f.path + badge(f))
                  .join(", ")}
                .
              </small>
            )}
            {!isFolder && mode !== "export" && targetFolder?.watch && (
              <small className="dvWatch">{warning(targetFolder)}</small>
            )}
            {(mode === "new" || mode === "read") && (
              <>
                <textarea
                  aria-label="Текст документа"
                  value={text}
                  readOnly={!writing}
                  onChange={(e) => write(e.target.value)}
                  placeholder={
                    writing ? "Введите текст…" : "Нет текста для просмотра"
                  }
                />
                {writing && (
                  <small>
                    TXT, MD, CSV, JSON · {bytes.toLocaleString("ru")} / 100 000
                    байт · UTF-8{dirty ? " · Не сохранено" : ""}
                  </small>
                )}
              </>
            )}
            {mode === "restore" && (
              <small>
                Вернётся в исходную папку, если она существует. Цитата останется
                отключённой.
              </small>
            )}
            {(mode !== "read" || detail?.editable) &&
              (mode !== "import" || source) && (
                <div className="dvLine">
                  <button
                    className="primary"
                    onClick={save}
                    disabled={
                      isFolder
                        ? !name.trim() ||
                          (targetFolder?.trail.length ?? 0) + height >
                            depthLimit
                        : writing
                          ? !text || bytes > 100000 || !dirty
                          : (mode !== "read" && !name.trim()) ||
                            (mode === "export" &&
                              preview &&
                              !detail?.preview_size)
                    }
                  >
                    {buttons[mode]}
                  </button>
                  <button onClick={back}>Отмена</button>
                </div>
              )}
          </>
        )}
      </fieldset>
    </div>
  );
}

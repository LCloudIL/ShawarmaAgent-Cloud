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
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB";
const date = (s: string) =>
  new Date(s).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" });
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
  return !f.watch ? "" : f.watch === "agent" ? " · AI" : " · Auto";
}
function warning(f: Branch) {
  return `Autopilot "${f.path}": ${f.watch === "agent" ? "text may be sent to the selected model" : f.watch === "csv" ? "CSV calculation in Linux" : "text extraction without AI"}. Subfolders are not watched by this rule.`;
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
        : "Check the name, file size, and access to the chat.",
    );
  return payload;
}
function error(e: unknown) {
  return e instanceof TypeError
    ? "No connection to the server. Check your connection."
    : e instanceof Error
      ? e.message
      : "Failed to open files.";
}
export default function Drive({ chatId }: { chatId: string }) {
  return chatId ? (
    <Manager key={chatId} cid={chatId} />
  ) : (
    <p>Create or choose a chat to open its files.</p>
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
    if (!dirty || confirm("Close without saving changes?")) panel("list");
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
      if (d.rev !== info.rev) throw Error("The file has changed. Refresh the list.");
      pick(d);
      display(info);
      write(info.text);
      choose("");
      panel("read");
    });
  }
  function history(id: string) {
    if (dirty && !confirm("Open the version without saving changes?")) return;
    void work(async () => {
      const old = id
        ? await request<Detail>(path + "?version=" + enc(id))
        : detail!;
      if (old.rev !== detail?.rev)
        throw Error("Refresh the list and open the file again.");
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
        .replace(/[^a-zA-Z0-9\u0430-\u044f\u0410-\u042f\u0451\u0401\u0456\u0406\u0457\u0407\u0454\u0404\u0491\u0490_-]+/g, "_")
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
          ? `Delete "${d.name}" and all versions permanently?`
          : `Move "${d.name}" to the trash? The selected quote will be disconnected.`,
      )
    )
      return;
    void work(() =>
      change(
        (trash ? "/trash/" : "/files/") + enc(d.id) + "?rev=" + enc(d.rev),
        "DELETE",
        undefined,
        trash ? "File deleted permanently." : "File moved to the trash.",
      ),
    );
  }
  function upload(file: File) {
    void work(async () => {
      if (!file.size || file.size > 5242880 || !allowed.test(file.name))
        throw Error("Choose a supported document of up to 5 MiB.");
      const body = new FormData();
      body.append("file", file);
      await request(uploads, "POST", body);
      done("File uploaded without a folder. Open it to move it.", "root");
    });
  }
  function save() {
    if (
      !isFolder &&
      mode !== "export" &&
      targetFolder?.watch === "agent" &&
      !confirm(
        `Sending text to AI is configured for the folder "${targetFolder.path}". Continue?`,
      )
    )
      return;
    if (
      mode === "read" &&
      version &&
      !confirm(
        "Replace the current text with this version? The current text will remain in the history.",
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
          done("Folder created.", created.id);
          return;
        }
        case "rename":
          return change(
            "/folders/" + current!.id,
            "PATCH",
            { name, parent: folder || null, rev: current!.rev },
            "Folder changes saved.",
          );
        case "new":
          return change(
            "/files",
            "POST",
            { ...dest, text },
            "File created.",
            folder || "root",
          );
        case "read":
          return version
            ? change(
                id + "/versions/" + enc(version),
                "POST",
                { rev },
                "Version restored.",
              )
            : change(id, "PUT", { rev, text }, "Changes saved.");
        case "move":
        case "copy":
          return change(
            id + (mode === "copy" ? "/copy" : ""),
            mode === "copy" ? "POST" : "PATCH",
            { ...dest, rev, chat: target },
            mode === "copy" ? "Copy created." : "Changes saved.",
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
              ? "The beginning of the text (up to 64 KiB) has been copied to the lab."
              : "Copy created in the lab.",
          );
          return;
        }
        case "import":
          return change(
            "/lab",
            "POST",
            { ...dest, source, version: data!.lab.version },
            "Copy from the lab created.",
            folder || "root",
          );
        case "restore":
          return change(
            "/trash/" + enc(file!.id),
            "POST",
            { name, rev },
            "File restored without the quote.",
            "all",
          );
      }
    });
  }
  const labels = {
    list: "Files",
    new: "New text",
    read: "File",
    move: "Name and location",
    copy: "Copy file",
    import: "From lab",
    export: "To lab",
    restore: "Restore file",
    folder: "New folder",
    rename: "Folder name and location",
  };
  const buttons = {
    list: "",
    new: "Create",
    read: version ? "Restore version" : "Save",
    move: "Apply",
    copy: "Copy",
    import: "Copy",
    export: "Copy",
    restore: "Restore",
    folder: "Create",
    rename: "Save",
  };
  const bytes =
    mode === "new" || mode === "read"
      ? new TextEncoder().encode(text).length
      : 0;
  const writing =
    mode === "new" || (mode === "read" && detail?.editable && !version);
  const download = (d: Doc) => (
    <a
      title={"Download " + d.name}
      aria-label={"Download " + d.name}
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
                  aria-label="Search files"
                  placeholder="Name or text"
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
                title="Refresh list"
                aria-label="Refresh list"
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
                    aria-label="Folder"
                    value={view}
                    onChange={(e) => browse(e.target.value)}
                  >
                    <option value="all">
                      All files · {data.files.length}/20
                    </option>
                    <option value="root">
                      Root · {data.files.filter((f) => !f.folder).length}
                    </option>
                    {nodes.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.path}
                        {badge(f)} ·{" "}
                        {data.files.filter((d) => d.folder === f.id).length}
                      </option>
                    ))}
                    <option value="trash">Trash · {data.trash.length}</option>
                  </select>
                  {current && (
                    <>
                      <button
                        title="Rename or move folder"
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
                        title="Delete empty folder"
                        onClick={() => {
                          if (
                            confirm(
                              `Delete the empty folder "${current.path}"?${current.watch ? " Autopilot will stop watching this folder." : ""}`,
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
                                "Folder deleted.",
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
                        All files
                      </>
                    ) : (
                      <>
                        <Trash2 />
                        Trash · {data.trash.length}
                      </>
                    )}
                  </button>
                </div>
                {current && (
                  <div
                    role="navigation"
                    className="dvCrumbs dvLine"
                    aria-label="Folder path"
                  >
                    <button onClick={() => browse("root")}>Root</button>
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
                    Files here do not take part in the chat. There is no auto-cleanup. Deleting
                    from the trash is irreversible, including versions.
                  </small>
                ) : (
                  <>
                    <div className="dvLine">
                      <button
                        className="primary"
                        onClick={() => {
                          write("");
                          rename("Note.txt");
                          put(current?.id || "");
                          panel("new");
                        }}
                      >
                        <FilePlus2 />
                        Text
                      </button>
                      <label className="dvUpload">
                        <Upload />
                        Upload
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
                        Folder
                      </button>
                      <button
                        onClick={() => {
                          startImport(data.lab.files[0]?.name || "");
                          put(current?.id || "");
                          panel("import");
                        }}
                      >
                        <FlaskConical />
                        From lab
                      </button>
                    </div>
                    <small>
                      PDF, DOCX, XLSX, TXT, MD, CSV, and JSON up to 5 MiB. Uploads go
                      without a folder. Search covers names and previews.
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
                                "No folder"}
                              {d.linked ? " · Has a quote" : ""}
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
                            Restore
                          </button>
                        ) : (
                          download(d)
                        )}
                        <button
                          title={trash ? "Delete permanently" : "Move to trash"}
                          aria-label={
                            (trash ? "Delete permanently: " : "Move to trash: ") +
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
                          ? "No matches. Change the search or folder."
                          : trash
                            ? "The trash is empty."
                            : current
                              ? "There are no files in this folder yet. Create a text or move a document here."
                              : "No files yet. Create a note, upload a document, or copy a lab result."}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {loading && <p role="status">Loading files…</p>}
          </>
        ) : (
          <>
            <div className="dvLine">
              <button onClick={back}>
                <ArrowLeft />Back to list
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
                    Name and folder
                  </button>
                  <button
                    onClick={() => destination("copy")}
                    disabled={dirty || !!version}
                  >
                    <Copy />
                    Copy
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
                    <FlaskConical />To lab
                  </button>
                </div>
                {detail.history.length > 0 && (
                  <select
                    aria-label="Version history"
                    value={version}
                    onChange={(e) => history(e.target.value)}
                  >
                    <option value="">Current version</option>
                    {detail.history.map((v, i) => (
                      <option key={v.id} value={v.id}>
                        −{i + 1} · {date(v.date)} · {size(v.size)}
                      </option>
                    ))}
                  </select>
                )}
                <small>
                  {detail.editable
                    ? "The 5 previous versions are kept. Changing the text will disconnect the quote."
                    : "Preview only: up to 100,000 characters. Download the original for the full file."}
                </small>
              </>
            )}
            {mode === "import" &&
              (data!.lab.files.length ? (
                <label>
                  Saved lab file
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
                  There are no files in the lab. First save a result in its
                  workspace.
                </p>
              ))}
            {mode === "export" && file && (
              <>
                <select
                  aria-label="Copy contents"
                  value={preview ? "txt" : "original"}
                  onChange={(e) => {
                    const txt = e.target.value === "txt";
                    asText(txt);
                    rename(labName(file, txt));
                  }}
                >
                  <option value="original" disabled={file.size > 65536}>
                    Original · {size(file.size)}
                  </option>
                  <option value="txt">Preview text · up to 64 KiB</option>
                </select>
                {preview && detail && (
                  <small>
                    {detail.preview_size > 65536
                      ? "Only the beginning of the text will be copied — up to 64 KiB."
                      : detail.preview_size
                        ? "Text size: " + size(detail.preview_size)
                        : "There is no text to copy. Recognize the document first."}
                  </small>
                )}
                <small>
                  A copy in this chat's lab without running code. Name up to 64
                  characters: letters, digits, hyphens, dots, and underscores. Limit:
                  16 files and 256 KiB.
                </small>
              </>
            )}
            {mode !== "read" && (mode !== "import" || source) && (
              <label>
                {isFolder ? "Folder name" : "Name with extension"}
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
                  Chat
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
                        {c.id === cid ? "current" : c.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  {mode === "copy"
                    ? "Only the current version is copied, without the quote."
                    : "When moving to another chat, versions are kept and the quote is disconnected."}
                </small>
              </>
            )}
            {(isFolder ||
              transfer ||
              mode === "new" ||
              (mode === "import" && source)) && (
              <label>
                {isFolder ? "Parent folder" : "Folder"}
                <select value={folder} onChange={(e) => put(e.target.value)}>
                  <option value="">{isFolder ? "Root" : "No folder"}</option>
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
                Up to 32 folders per chat and {depthLimit} nesting levels.
                {mode === "rename" &&
                  " Files and nested folders will move together with the folder."}
                {targetFolder?.watch &&
                  " The parent folder's rule does not apply to subfolders."}
              </small>
            )}
            {subtree.some((f) => f.watch) && (
              <small className="dvWatch">
                Active Autopilot rules will be kept after moving or
                renaming:{" "}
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
                  aria-label="Document text"
                  value={text}
                  readOnly={!writing}
                  onChange={(e) => write(e.target.value)}
                  placeholder={
                    writing ? "Enter text…" : "No text to preview"
                  }
                />
                {writing && (
                  <small>
                    TXT, MD, CSV, JSON · {bytes.toLocaleString("en-US")} / 100 000
                    bytes · UTF-8{dirty ? " · Unsaved" : ""}
                  </small>
                )}
              </>
            )}
            {mode === "restore" && (
              <small>
                It will return to its original folder if it exists. The quote will remain
                disconnected.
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
                  <button onClick={back}>Cancel</button>
                </div>
              )}
          </>
        )}
      </fieldset>
    </div>
  );
}

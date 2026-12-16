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
  new Date(date).toLocaleString("en-US", {
    dateStyle: "short",
    timeStyle: "short",
  });
const state = (r: Row) =>
  r.detached
    ? "Copy detached"
    : r.published
      ? `${r.enabled ? "Enabled" : "Disabled"} v${r.published}`
      : "Not enabled";

export default function Bundles({ chatId }: { chatId: string }) {
  return chatId ? (
    <Panel key={chatId} chatId={chatId} />
  ) : (
    <p>Open or create a chat to work with bundles.</p>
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
        typeof msg === "string" ? msg : "Failed to process the request.",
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
          setIssue("Failed to open the list. Check your connection and sign-in.");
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
          ? "Check your connection and the file encoding (UTF-8)."
          : e instanceof Error
            ? e.message
            : "Request error.",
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
          "Version saved. The library did not change.",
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
        setNotice("Bundle deleted.");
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
          ? "New version created. The library did not change."
          : name === "activate"
            ? "Version enabled for this chat."
            : "Copy disabled.",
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
      if (file.size > 131072) throw Error("File is larger than 128 KiB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      if (i === undefined) {
        if (!/\.json$/i.test(file.name)) throw Error("Choose a JSON file.");
        setQuery("");
        show(
          await request<Detail>("/import", "POST", text),
          "New bundle added. Check the text before enabling.",
        );
        return;
      }
      if (
        !(i ? /\.(md|txt)$/ : /\.md$/i).test(file.name) ||
        [...text].length > (i ? 4000 : 8000) ||
        text.includes("\0")
      )
        throw Error("Check the file extension, text and size.");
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
      <div role="status">{busy ? "Please wait…" : notice}</div>
      <fieldset disabled={busy}>
        {draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <h3>
              {view ? "New version" : "New bundle"} ·{" "}
              {size.toLocaleString("en-US")} / 9 000
            </h3>
            <label>
              Title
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
                      aria-label={"File name " + i}
                      value={f.name.slice(11)}
                      required
                      maxLength={64}
                      pattern={"[A-Za-z0-9_\\-]{1,60}\\.(md|txt)"}
                      title="1–60 characters: Latin letters, digits, _ or - and a .md or .txt extension"
                      onChange={(e) =>
                        patch(i, { name: "references/" + e.target.value })
                      }
                    />
                  )}
                  <label className="bnUpload">
                    <Upload />
                    From file
                    <input
                      type="file"
                      accept={i ? ".md,.txt" : ".md"}
                      onChange={(e) => load(e.target, i)}
                    />
                  </label>
                  {i > 0 && (
                    <button
                      type="button"
                      aria-label={"Delete file " + i}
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
                  {i ? "Reference text" : "Instruction"} · {[...f.text].length}{" "}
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
              Up to eight .md or .txt files. Names use Latin letters, digits, _ and -.
              Saving does not enable the skill.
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
                Reference
              </button>
              <button
                type="button"
                onClick={() => {
                  clear();
                  setDraft(null);
                }}
              >
                Cancel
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
                Save
              </button>
            </div>
          </form>
        ) : view ? (
          <>
            <div className="bnBar">
              <button onClick={back}>
                <ArrowLeft />
                All bundles
              </button>
              <b>{state(view)}</b>
            </div>
            <h3>{view.package.title}</h3>
            <label>
              Version history
              <select
                value={view.revision}
                onChange={(e) => open(view, Number(e.target.value))}
              >
                {view.history.map((h) => (
                  <option key={h.revision} value={h.revision}>
                    v{h.revision}
                    {h.revision === view.head ? " · current" : ""}
                    {h.restored_from ? " · from v" + h.restored_from : ""} ·{" "}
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
                  Edit
                </button>
              ) : (
                <button
                  onClick={() =>
                    action(
                      "rollback",
                      `Create a new version from v${view.revision}? The library will not change.`,
                    )
                  }
                >
                  Restore v{view.revision}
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
                The copy was changed or deleted in the library. Check it separately:
                enabling creates a new entry.
              </p>
            )}
            <p>
              For this chat only. Check all files: the enabled version
              may be passed to the model when it matches a request. Edits and
              rollback do not update the copy automatically.
            </p>
            <div className="bnBar">
              {view.revision === view.head &&
                (!view.enabled || view.head !== view.published) && (
                  <button
                    className="primary"
                    onClick={() =>
                      action(
                        "activate",
                        `Enable v${view.head} in this chat's library? All files may be passed to the model. Manually edited copies will stay separate.`,
                      )
                    }
                  >
                    Enable v{view.head}
                  </button>
                )}
              {view.enabled && (
                <button
                  onClick={() =>
                    action(
                      "deactivate",
                      `Disable v${view.published} in the library?`,
                    )
                  }
                >
                  Disable v{view.published}
                </button>
              )}
              <button
                onClick={() =>
                  action(
                    "delete",
                    "Delete the whole bundle, its history and the linked copy from the library? Manually edited entries will remain.",
                  )
                }
              >
                <Trash2 />
                Delete bundle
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
                New bundle
              </button>
              <button onClick={() => upload.current?.click()}>
                <Upload />
                Import JSON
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
              SKILL.md and reference files for this chat. Import adds a
              separate bundle without enabling it. Text only, no code execution.
            </p>
            <input
              type="search"
              aria-label="Search bundles"
              placeholder="Search by title"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!busy && !shown.length && (
              <p>{query ? "No matches." : "No bundles here yet."}</p>
            )}
            {shown.map((r) => (
              <button className="bnItem" key={r.id} onClick={() => open(r)}>
                <FileText />
                <span>
                  {r.title}
                  <small>
                    v{r.head} · files: {r.count} · {stamp(r.created)}
                  </small>
                </span>
                <b>{state(r)}</b>
                <ChevronRight />
              </button>
            ))}
            {issue && <button onClick={back}>Refresh list</button>}
          </>
        )}
      </fieldset>
    </div>
  );
}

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
type Tab = "Chats" | "History" | "Files";
const base = "/api/spaces";
const files = (id: string) => `/chats/${encodeURIComponent(id)}/files`;
const statuses: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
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
        : "Failed to complete the request",
    );
  return result;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Connection error";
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
  const [tab, setTab] = useState<Tab>("Chats");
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
      if (tab === "History") {
        const p = await api<Page>(
          `/history?${params}&before=${cursor}`,
          "GET",
          undefined,
          signal,
        );
        if (!signal.aborted) setPage(p);
      }
      if (tab === "Files" && cid) {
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
          Newer
        </button>
        <small>Page {cursors.length + 1}</small>
        <button
          type="button"
          disabled={!page?.next}
          onClick={() => {
            if (page?.next) setCursors([...cursors, page.next]);
          }}
        >
          Older
          <ArrowRight />
        </button>
      </div>
    );
  }
  return (
    <div className="z-spaces">
      <fieldset disabled={busy}>
        <div className="sp-line sp-tabs">
          {(["Chats", "History", "Files"] as Tab[]).map((t, i) => (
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
              Refresh
            </button>
          </div>
        )}
        {loading && <small role="status">Loading…</small>}
        {busy && <small role="status">Saving…</small>}
        {tab === "Chats" ? (
          <>
            <div className="sp-line">
              <select
                aria-label="Space"
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value);
                  setEdit(null);
                }}
              >
                <option value="*">
                  All spaces · {index.chats.length}
                </option>
                <option value="">No space</option>
                {index.spaces.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                title="Create space"
                onClick={() => setEdit({ path: "", name: "" })}
              >
                <Plus />
                Create
              </button>
              {space && (
                <>
                  <button
                    type="button"
                    aria-label="Rename space"
                    onClick={() =>
                      setEdit({ path: "/" + space.id, name: space.name })
                    }
                  >
                    <Pencil />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete space"
                    onClick={() => {
                      if (
                        confirm(
                          "Delete the space? Chats and files will be kept.",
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
                    ? "Chat name"
                    : "Space name"}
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
                    Save
                  </button>
                  <button type="button" onClick={() => setEdit(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
            <input
              type="search"
              aria-label="Chat name"
              placeholder="Search by chat name"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {!loading && !visible.length && (
              <p>
                No chats. Move a chat here from the "All spaces" list.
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
                    aria-label={"Rename chat " + c.title}
                    onClick={() =>
                      setEdit({ path: "/chats/" + c.id, name: c.title })
                    }
                  >
                    <Pencil />
                  </button>
                </div>
                <div className="sp-line">
                  <select
                    aria-label={"Move chat " + c.title}
                    value={c.space_id || ""}
                    onChange={(e) =>
                      mutate("/chats/" + c.id, "PUT", {
                        space_id: e.target.value || null,
                      })
                    }
                  >
                    <option value="">No space</option>
                    {index.spaces.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    title="Chat history"
                    onClick={() => change("History", c.id)}
                  >
                    <History />
                    History
                  </button>
                  <button
                    type="button"
                    title="Chat files"
                    onClick={() => change("Files", c.id)}
                  >
                    <FileText />
                    Files
                  </button>
                </div>
              </div>
            ))}
          </>
        ) : (
          <select
            aria-label="Chat"
            value={cid}
            onChange={(e) => change(tab, e.target.value)}
          >
            <option value="">
              {tab === "History" ? "All chats" : "Choose a chat"}
            </option>
            {index.chats.map((c) => (
              <option value={c.id} key={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}
        {tab === "History" && (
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
                aria-label="Search all history"
                placeholder="Prompt or reply"
                onChange={(e) => setTerm(e.target.value)}
              />
              <button className="sp-action">
                <Search />
                Search
              </button>
            </form>
            <a href={`${base}/history?${params}&export=true`} download>
              <Download />
              {search
                ? `Download results «${search}»`
                : "Download all history"}{" "}
              · JSON
            </a>
            {page &&
              (!page.rows.length ? (
                <p>No messages found</p>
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
                          "Open chat"}
                        <ArrowRight />
                      </button>
                      <small>
                        {new Date(r.created_at).toLocaleString("en-US")} ·{" "}
                        {statuses[r.status] || r.status}
                      </small>
                      <b>You</b>
                      <p>{r.prompt}</p>
                      {r.result && (
                        <>
                          <b>Reply</b>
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
        {tab === "Files" && current && (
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
                  setError("File size: from 1 byte to 5 MiB");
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
              Upload file
            </button>
            <small>
              PDF up to 100 pages, DOCX, XLSX, TXT, MD, CSV and JSON (UTF-8) · up to 5
              MiB · files: {docs.length}/20
            </small>
            <details className="sp-limits">
              <summary>Which Word and Excel documents are supported?</summary>
              <p>
                Simple DOCX and XLSX files without a password, macros, external links, or
                embedded objects. Up to 16 MiB after unpacking and 4 MiB per
                part. In DOCX, paragraphs and tables up to 2,000 rows in total are read.
              </p>
              <p>
                XLSX: up to 16 sheets, 2,000 rows, and 25,000 cells per workbook, up to 128
                columns. Simple formulas are replaced with a "[formula]" marker without
                evaluation; complex ones may cause the upload to be rejected.
              </p>
            </details>
            <p>
              The model receives only enabled excerpts from this chat. They are
              sent on every run, including scheduled ones, until
              you disable them.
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
                    aria-label={"Download " + d.name}
                    href={`${base}${files(cid)}/${d.id}?download=true`}
                    download
                  >
                    <Download />
                  </a>
                  <button
                    type="button"
                    aria-label={"Delete " + d.name}
                    onClick={() => {
                      if (confirm(`Move to trash: ${d.name}? The selected excerpt will be disabled.`))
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
                  {Math.ceil(d.size / 1024)} KB ·{" "}
                  {d.excerpt ? "Excerpt enabled" : "Not sent to the model"}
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
                      Disable excerpt
                    </button>
                  </>
                )}
                {file?.id === d.id &&
                  !loading &&
                  (preview.trim() ? (
                    <>
                      <small>
                        Select up to 3,000 characters from the first 100,000. Up to three
                        files per chat.
                      </small>
                      {/\.xlsx$/i.test(d.name) && (
                        <small>
                          Original values are shown, including hidden ones. Dates
                          may be numbers. Formulas are not evaluated.
                        </small>
                      )}
                      <textarea
                        aria-label="Text to select from"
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
                        {d.excerpt ? "Replace" : "Enable"} excerpt ·{" "}
                        {Array.from(snippet).length}
                      </button>
                    </>
                  ) : (
                    <p>
                      No text available. Scan recognition is not
                      supported.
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

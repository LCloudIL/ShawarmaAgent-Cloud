import { useEffect, useRef, useState } from "react";
import { Paperclip, Upload, Check, X } from "lucide-react";
export type Piece = { id: string; name: string; excerpt: string };
type Meta = { id: string; name: string; size: number; excerpt: string };
export default function Attachments({
  chatId,
  pieces,
  change,
  created,
}: {
  chatId: string;
  pieces: Piece[];
  change: (rows: Piece[]) => void;
  created: (cid: string) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null),
    area = useRef<HTMLTextAreaElement>(null);
  const [items, list] = useState<Meta[]>([]),
    [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [file, pick] = useState<Meta>(),
    [text, show] = useState(""),
    [part, mark] = useState("");
  function url(cid: string) {
    return "/api/spaces/chats/" + encodeURIComponent(cid) + "/files";
  }
  async function request(path: string, options?: RequestInit) {
    const res = await fetch(path, options),
      d = await res.json();
    if (!res.ok)
      throw Error(
        typeof d.detail === "string"
          ? d.detail
          : "Could not load the document",
      );
    return d;
  }
  async function work(fn: () => Promise<void>) {
    wait(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Document error");
    } finally {
      wait(false);
    }
  }
  async function display(cid: string, item: Meta) {
    const d = await request(url(cid) + "/" + item.id);
    show(d.preview);
    pick(item);
    mark(
      pieces.find((x) => x.id === item.id)?.excerpt ||
        d.preview.slice(0, 10000),
    );
  }
  async function upload(files: File[]) {
    await work(async () => {
      if (files.length > 10) throw Error("Choose up to 10 files at a time");
      let cid = chatId;
      for (const f of files) {
        if (
          f.size > 5242880 ||
          !f.size ||
          !/\.(pdf|docx|xlsx|csv|json|md|txt)$/i.test(f.name)
        )
          throw Error("Unsupported type or size: " + f.name);
      }
      if (!cid) {
        cid = (
          await request("/api/setup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: files[0].name.slice(0, 60) }),
          })
        ).chat_id;
        created(cid);
      }
      for (const f of files) {
        const data = new FormData();
        data.append("file", f);
        const item = await request(url(cid), { method: "POST", body: data });
        const rows = await request(url(cid));
        list(rows);
        if (files.length === 1)
          await display(
            cid,
            rows.find((i: Meta) => i.id === item.id),
          );
      }
    });
  }
  useEffect(() => {
    if (!chatId) list([]);
  }, [chatId]);
  const existing = pieces.some((x) => x.id === file?.id);
  return (
    <>
      <button
        type="button"
        aria-label="Chat documents"
        title="Chat documents"
        onClick={() => {
          modal.current?.showModal();
          pick(undefined);
          void work(async () => list(chatId ? await request(url(chatId)) : []));
        }}
      >
        <Paperclip />
        {pieces.length || null}
      </button>
      <dialog
        className="studio attach"
        ref={modal}
        aria-label="Chat documents"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <div className="stHead">
          <div>
            <strong>Chat documents</strong>
            <small>PDF · DOCX · XLSX · CSV · JSON · TXT · MD</small>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Close documents"
            onClick={() => modal.current?.close()}
          >
            <X />
          </button>
        </div>
        <div className="stBody">
          <p>
            Uploading saves the file in this chat. For a new chat, a record is
            created. Only selected excerpts are sent to the model when you send
            a message.
          </p>
          <div className="ww-bar">
            <input
              ref={input}
              hidden
              type="file"
              multiple
              accept=".docx,.xlsx,.pdf,.txt,.csv,.md,.json"
              onChange={(e) => {
                const fs = Array.from(e.target.files || []);
                if (fs.length) void upload(fs);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => input.current?.click()}
              className="primary"
            >
              <Upload />
              Upload
            </button>
            <small>Up to 5 MiB per file · {pieces.length} of 3 selected</small>
          </div>
          {error && <div role="alert">{error}</div>}
          {busy && <p>Processing…</p>}
          <div className="attachlist">
            {items.map((i) => (
              <button
                type="button"
                key={i.id}
                disabled={busy}
                onClick={() => work(() => display(chatId, i))}
                aria-pressed={file?.id === i.id}
              >
                {pieces.some((x) => x.id === i.id) && <Check />}
                {i.name} · {Math.ceil(i.size / 1024)} KB
                {i.excerpt ? " · has a pinned excerpt" : ""}
              </button>
            ))}
          </div>
          {file && (
            <div className="stForm">
              <strong>{file.name}</strong>
              <textarea
                readOnly
                ref={area}
                aria-label="Document preview"
                rows={10}
                value={text}
                onSelect={(e) => {
                  const el = e.currentTarget;
                  if (el.selectionEnd > el.selectionStart)
                    mark(text.slice(el.selectionStart, el.selectionEnd));
                }}
              />
              <p>
                By default, the first 10,000 characters. Select a different excerpt in
                the text above. Scanned PDFs without a text layer need
                recognition. Selected: {part.length}.
              </p>
              <button
                className="primary"
                type="button"
                disabled={
                  busy ||
                  !part.trim() ||
                  part.length > 10000 ||
                  (!existing && pieces.length >= 3)
                }
                onClick={() => {
                  change([
                    ...pieces.filter((i) => i.id !== file.id),
                    { id: file.id, name: file.name, excerpt: part },
                  ]);
                  modal.current?.close();
                }}
              >
                Attach to message
              </button>
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}

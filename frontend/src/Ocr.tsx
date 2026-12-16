import { useEffect, useRef, useState } from "react";
import { FilePlus2, ScanText, Upload, ShieldCheck } from "lucide-react";
import "./Ocr.css";

type Doc = { id: string; name: string };
type Result = {
  text: string;
  first: number;
  last: number;
  pages: number;
  empty: number[];
};
const types: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
async function request<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok || !data)
    throw new Error(
      typeof data?.detail === "string"
        ? data.detail
        : "Could not complete the request. Check the file and your connection.",
    );
  return data;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Connection error";
}
export default function Ocr({ chatId }: { chatId: string }) {
  return <Panel key={chatId} chatId={chatId} />;
}
function Panel({ chatId }: { chatId: string }) {
  const [local, setLocal] = useState(true);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [file, setFile] = useState<File>();
  const [result, setResult] = useState<Result>();
  const [thumbnail, showPhoto] = useState("");
  useEffect(() => {
    if (!file || !result || /\.pdf$/i.test(file.name)) {
      showPhoto("");
      return;
    }
    const u = URL.createObjectURL(file);
    showPhoto(u);
    return () => URL.revokeObjectURL(u);
  }, [file, result]);
  const [id, setId] = useState("");
  const [lang, setLang] = useState("mixed");
  const [first, setFirst] = useState("1");
  const [last, setLast] = useState("");
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const path = `/chats/${encodeURIComponent(chatId)}/files`;
  const url = "/api/spaces" + path;
  const source = local ? file : docs?.find((d) => d.id === id);
  const name = source?.name || "";
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const mime = Object.hasOwn(types, ext) ? types[ext] : "";
  const pdf = mime === "application/pdf";
  const start = Number(first),
    end = Number(last || first);
  const invalid =
    pdf &&
    !(
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      start > 0 &&
      end <= 100 &&
      start <= end &&
      end - start < 5
    );
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (local || !chatId) return;
    const ac = new AbortController();
    setDocs(null);
    request<Doc[]>(url, { signal: ac.signal })
      .then((list) => {
        if (ac.signal.aborted) return;
        const pdfs = list.filter((d) => /\.pdf$/i.test(d.name));
        setDocs(pdfs);
        setId(pdfs[0]?.id || "");
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setDocs([]);
          setError(message(e));
        }
      });
    return () => ac.abort();
  }, [local, chatId, url]);
  async function act(save: boolean) {
    if (!source || busy) return;
    setBusy(true);
    setError("");
    const ac = new AbortController();
    pending.current = ac;
    try {
      if (save) {
        const base =
          name
            .replace(/\.[^.]+$/, "")
            .replace(/[^\p{L}\p{N} _-]/gu, "_")
            .trim()
            .slice(0, 84) || "Scan";
        const form = new FormData();
        form.append(
          "file",
          new Blob([value], { type: "text/plain;charset=utf-8" }),
          `${base} — OCR${pdf ? ` ${start}–${end}` : ""}.txt`,
        );
        const doc = await request<Doc>(url, {
          method: "POST",
          body: form,
          signal: ac.signal,
        });
        setSaved(doc.name);
      } else {
        if (!mime) throw new Error("Choose a PDF, PNG, JPEG, or WebP");
        if (local && (!file?.size || file.size > 5 * 1024 ** 2))
          throw new Error("A non-empty file up to 5 MiB is required");
        const query = new URLSearchParams({ language: lang });
        if (pdf) {
          query.set("first", String(start));
          query.set("last", String(end));
        }
        const target =
          "/api/ocr" + (local ? "" : path + "/" + encodeURIComponent(id));
        const preview = await request<Result>(target + "?" + query, {
          method: "POST",
          signal: ac.signal,
          ...(local ? { body: file, headers: { "Content-Type": mime } } : {}),
        });
        setResult(preview);
        setValue(preview.text);
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function change(next: boolean) {
    if (local === next) return;
    setLocal(next);
    setError("");
    setFirst("1");
    setLast("");
  }
  function reset() {
    if (
      !saved &&
      value !== result?.text &&
      !window.confirm("Close without saving your edits?")
    )
      return;
    setResult(undefined);
    setValue("");
    setSaved("");
    setError("");
  }
  return (
    <section className="ocr">
      <p className="ocr-info">
        <ShieldCheck aria-hidden /> On your server · not sent to AI
      </p>
      {!result ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(false);
          }}
        >
          <fieldset disabled={busy}>
            <div className="ocr-switch">
              <button
                type="button"
                aria-pressed={local}
                onClick={() => change(true)}
              >
                From device
              </button>
              <button
                type="button"
                disabled={!chatId}
                aria-pressed={!local}
                onClick={() => change(false)}
              >
                PDF from chat
              </button>
            </div>
            {local ? (
              <>
                <label className="ocr-upload">
                  <Upload aria-hidden />
                  <strong>{name || "Choose a scan or photo"}</strong>
                  <small>PDF, PNG, JPEG, WebP · up to 5 MiB</small>
                  <input
                    type="file"
                    aria-label="Choose a scan or photo"
                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                    onChange={(e) => {
                      setFile(e.target.files?.[0]);
                      setError("");
                      setFirst("1");
                      setLast("");
                    }}
                  />
                </label>
                <small>
                  One frame up to 16 MP. PDF without a password or links, up to 100 pages.
                  The source is not added to the chat.
                </small>
              </>
            ) : (
              <label>
                File from the current chat
                <select
                  value={id}
                  onChange={(e) => {
                    setId(e.target.value);
                    setFirst("1");
                    setLast("");
                    setError("");
                  }}
                  disabled={!docs?.length}
                >
                  {docs?.length ? (
                    docs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))
                  ) : (
                    <option value="">
                      {docs ? "No PDFs in this chat" : "Loading…"}
                    </option>
                  )}
                </select>
              </label>
            )}
            <label>
              Text language
              <select value={lang} onChange={(e) => setLang(e.target.value)}>
                <option value="mixed">Mixed · RU + UK + EN</option>
                <option value="ru">Russian</option>
                <option value="uk">Ukrainian</option>
                <option value="en">English</option>
              </select>
            </label>
            {pdf && (
              <>
                <div className="ocr-pages">
                  <label>
                    First page
                    <input
                      required
                      type="number"
                      min={1}
                      max={100}
                      value={first}
                      onChange={(e) => setFirst(e.target.value)}
                    />
                  </label>
                  <label>
                    Last
                    <input
                      type="number"
                      min={start || 1}
                      max={Math.min(100, start + 4)}
                      value={last}
                      placeholder={first}
                      onChange={(e) => setLast(e.target.value)}
                    />
                  </label>
                </div>
                <small className={invalid ? "ocr-warn" : ""}>
                  From 1 to 5 consecutive pages. For a single page, specify only the start.
                </small>
              </>
            )}
            <button
              className="primary"
              type="submit"
              disabled={!source || invalid}
            >
              <ScanText aria-hidden />
              {busy ? "Recognizing… up to a minute" : "Recognize text"}
            </button>
          </fieldset>
        </form>
      ) : (
        <>
          <strong>{name}</strong>
          {thumbnail && (
            <img
              className="ocr-thumb"
              src={thumbnail}
              alt="Original for comparison"
            />
          )}
          {pdf && (
            <small>
              Pages {result.first}–{result.last} of {result.pages}
            </small>
          )}
          {!!result.empty.length && (
            <p className="ocr-warn">
              No text found on page(s) {result.empty.join(", ")}. Try a
              clearer scan.
            </p>
          )}
          <label>
            Check and correct the text
            <textarea
              value={value}
              readOnly={busy || !!saved}
              spellCheck={false}
              maxLength={100000}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <small>
            {value.length.toLocaleString("en-US")} / 100 000 ·{" "}
            {saved
              ? "The original is unchanged."
              : chatId
                ? "A separate file will be created in the current chat."
                : "Open a chat to save the file."}
          </small>
          {saved ? (
            <p role="status">Saved: {saved}</p>
          ) : (
            <button
              className="primary"
              disabled={
                !chatId || busy || !value.trim() || value.length > 100000
              }
              onClick={() => void act(true)}
            >
              <FilePlus2 aria-hidden />
              {busy ? "Saving…" : "Save TXT in chat"}
            </button>
          )}
          <button disabled={busy} onClick={reset}>
            {saved ? "Recognize another" : "Back to settings"}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

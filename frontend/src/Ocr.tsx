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
        : "Не удалось выполнить запрос. Проверьте файл и подключение.",
    );
  return data;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Ошибка соединения";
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
            .slice(0, 84) || "Скан";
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
        if (!mime) throw new Error("Выберите PDF, PNG, JPEG или WebP");
        if (local && (!file?.size || file.size > 5 * 1024 ** 2))
          throw new Error("Нужен непустой файл до 5 МиБ");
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
      !window.confirm("Закрыть без сохранения правок?")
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
        <ShieldCheck aria-hidden /> На вашем сервере · без отправки в ИИ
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
                С устройства
              </button>
              <button
                type="button"
                disabled={!chatId}
                aria-pressed={!local}
                onClick={() => change(false)}
              >
                PDF из чата
              </button>
            </div>
            {local ? (
              <>
                <label className="ocr-upload">
                  <Upload aria-hidden />
                  <strong>{name || "Выберите скан или фото"}</strong>
                  <small>PDF, PNG, JPEG, WebP · до 5 МиБ</small>
                  <input
                    type="file"
                    aria-label="Выбрать скан или фото"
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
                  Один кадр до 16 Мп. PDF без пароля и ссылок, до 100 страниц.
                  Исходник не добавляется в чат.
                </small>
              </>
            ) : (
              <label>
                Файл текущего чата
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
                      {docs ? "Нет PDF в этом чате" : "Загрузка…"}
                    </option>
                  )}
                </select>
              </label>
            )}
            <label>
              Язык текста
              <select value={lang} onChange={(e) => setLang(e.target.value)}>
                <option value="mixed">Смешанный · RU + UK + EN</option>
                <option value="ru">Русский</option>
                <option value="uk">Українська</option>
                <option value="en">English</option>
              </select>
            </label>
            {pdf && (
              <>
                <div className="ocr-pages">
                  <label>
                    Первая страница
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
                    Последняя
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
                  От 1 до 5 страниц подряд. Для одной укажите только начало.
                </small>
              </>
            )}
            <button
              className="primary"
              type="submit"
              disabled={!source || invalid}
            >
              <ScanText aria-hidden />
              {busy ? "Распознаём… до минуты" : "Распознать текст"}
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
              alt="Оригинал для сверки"
            />
          )}
          {pdf && (
            <small>
              Страницы {result.first}–{result.last} из {result.pages}
            </small>
          )}
          {!!result.empty.length && (
            <p className="ocr-warn">
              Текст не найден на стр. {result.empty.join(", ")}. Попробуйте
              более чёткий скан.
            </p>
          )}
          <label>
            Проверьте и исправьте текст
            <textarea
              value={value}
              readOnly={busy || !!saved}
              spellCheck={false}
              maxLength={100000}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <small>
            {value.length.toLocaleString("ru-RU")} / 100 000 ·{" "}
            {saved
              ? "Оригинал не изменён."
              : chatId
                ? "Будет создан отдельный файл в текущем чате."
                : "Чтобы сохранить файл, откройте чат."}
          </small>
          {saved ? (
            <p role="status">Сохранено: {saved}</p>
          ) : (
            <button
              className="primary"
              disabled={
                !chatId || busy || !value.trim() || value.length > 100000
              }
              onClick={() => void act(true)}
            >
              <FilePlus2 aria-hidden />
              {busy ? "Сохраняем…" : "Сохранить TXT в чате"}
            </button>
          )}
          <button disabled={busy} onClick={reset}>
            {saved ? "Распознать ещё" : "Вернуться к настройкам"}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

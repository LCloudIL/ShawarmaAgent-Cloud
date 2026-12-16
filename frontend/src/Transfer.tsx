import { useRef, useState } from "react";
import {
  Archive,
  Download,
  FileCheck2,
  LockKeyhole,
  Upload,
} from "lucide-react";
import "./Transfer.css";

type Counts = {
  space: number;
  chat: number;
  job: number;
  file: number;
  photo: number;
  entry: number;
  skill: number;
  global_entries: number;
};
type Review = {
  counts: Counts;
  names: string[];
  titles: string[];
  duplicate: boolean;
  expires: number;
  token: string;
};
type Action = "export" | "preview" | "import";
const maxBytes = 15_000_000;
const again = "Эти данные уже переносились. Новых записей нет.";

async function request(action: Action, meta: object, archive?: File) {
  const response = await fetch(`/api/portability/${action}`, {
    method: "POST",
    cache: "no-store",
    body: new Blob(
      [JSON.stringify(meta) + "\n", ...(archive ? [archive] : [])],
      {
        type: "application/octet-stream",
      },
    ),
  }).catch(() => {
    throw new Error(
      "Нет связи с сервером. Проверьте соединение и повторите запрос.",
    );
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(
      typeof error?.detail === "string"
        ? error.detail
        : "Не удалось выполнить перенос. Проверьте вход и размер файла.",
    );
  }
  return response;
}

function save(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `shawarma-${new Date().toISOString().slice(0, 10)}.pwabackup`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function Summary({ review }: { review: Review }) {
  const { counts: c, titles, names } = review;
  const stats = [
    ["Пространства", c.space],
    ["Чаты", c.chat],
    ["Запросы", c.job],
    ["Фото", c.photo],
    ["Файлы", c.file],
    ["Память", c.entry - c.skill],
    ["Навыки", c.skill],
  ] as const;
  return (
    <section className="tr-summary" aria-label="Проверка архива">
      <h3>
        <FileCheck2 /> Содержимое архива
      </h3>
      <dl>
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {names.length > 0 && (
        <p>
          Пространства: {names.join(" · ")}
          {c.space > names.length && " …"}
        </p>
      )}
      {titles.length > 0 && (
        <p>
          Чаты: {titles.join(" · ")}
          {c.chat > titles.length && " …"}
        </p>
      )}
      {c.entry > 0 && (
        <p>
          Общих записей библиотеки: {c.global_entries}. Остальные привязаны к
          новым чатам.
        </p>
      )}
      {review.duplicate ? (
        <strong role="status">{again}</strong>
      ) : (
        <>
          <strong>Пока ничего не добавлено.</strong>
          <p>
            Будут созданы только новые записи, даже при совпадении названий.
            Память, навыки и фрагменты файлов будут отключены. Задания не
            запустятся.
          </p>
          <p>
            Продолжайте только с доверенным архивом. Если написать в
            перенесённый чат, модель может получить его историю.
          </p>
        </>
      )}
    </section>
  );
}

export default function Transfer({ chatId }: { chatId: string }) {
  const [reading, setReading] = useState(false);
  const [scope, setScope] = useState("all");
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  function reset() {
    setReview(undefined);
    setNotice("");
    setError("");
  }
  function clearPasswords() {
    if (password.current) password.current.value = "";
    if (repeat.current) repeat.current.value = "";
  }
  function change(tab: boolean) {
    if (reading === tab) return;
    reset();
    clearPasswords();
    setFile(undefined);
    setReading(tab);
  }
  async function run(action: Action) {
    if (busy) return;
    const pass = password.current?.value || "";
    setError("");
    setNotice("");
    if (
      !pass.trim() ||
      Array.from(pass).length < 12 ||
      Array.from(pass).length > 256
    ) {
      setError("Пароль архива: от 12 до 256 символов.");
      return;
    }
    if (!reading && pass !== repeat.current?.value) {
      setError("Пароли не совпадают. Проверьте повторный ввод.");
      return;
    }
    setBusy(true);
    try {
      if (action === "export") {
        const response = await request(action, {
          password: pass,
          scope,
          chat_id: scope === "chat" ? chatId : null,
        });
        save(await response.blob());
        clearPasswords();
        setNotice(
          "Архив подготовлен. Проверьте загрузки и сохраните пароль отдельно.",
        );
      } else if (action === "preview" && file) {
        const response = await request(action, { password: pass }, file);
        const data: Review = await response.json();
        if (data.duplicate) clearPasswords();
        setReview(data);
      } else if (action === "import" && review && file && !review.duplicate) {
        const response = await request(
          action,
          {
            password: pass,
            confirm: true,
            expires: review.expires,
            token: review.token,
          },
          file,
        );
        const { duplicate } = await response.json();
        clearPasswords();
        setFile(undefined);
        if (picker.current) picker.current.value = "";
        setReview(undefined);
        setNotice(
          duplicate
            ? again
            : `Перенос завершён. Добавлено чатов: ${review.counts.chat}, записей библиотеки: ${review.counts.entry}. Список чатов обновится автоматически.`,
        );
      }
    } catch (e) {
      setReview(undefined);
      setError(
        e instanceof Error ? e.message : "Не удалось выполнить перенос.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="z-transfer">
      <fieldset disabled={busy} aria-busy={busy}>
        <div className="tr-tabs">
          <button
            type="button"
            aria-pressed={!reading}
            onClick={() => change(false)}
          >
            <Download />
            Сохранить
          </button>
          <button
            type="button"
            aria-pressed={reading}
            onClick={() => change(true)}
          >
            <Upload />
            Перенести
          </button>
        </div>
        {reading ? (
          <>
            <p>
              Выберите архив другой установки PWA. Сначала проверим состав без
              записи в базу. Файлы .minisbak открываются отдельной утилитой.
            </p>
            <label>
              Архив .pwabackup · до 15 МБ
              <input
                type="file"
                ref={picker}
                accept=".pwabackup,application/octet-stream"
                onChange={(e) => {
                  reset();
                  const next = e.currentTarget.files?.[0];
                  if (next && (!next.size || next.size > maxBytes)) {
                    setError("Нужен непустой архив до 15 МБ.");
                    e.currentTarget.value = "";
                    setFile(undefined);
                  } else setFile(next);
                }}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Что сохранить
              <select
                value={scope}
                onChange={(e) => {
                  reset();
                  setScope(e.target.value);
                }}
              >
                <option value="all">Все чаты, пространства и библиотека</option>
                <option value="chat" disabled={!chatId}>
                  Текущий чат и его локальная библиотека
                </option>
                <option value="global">Только общая память и навыки</option>
              </select>
            </label>
            <p>
              {scope === "global"
                ? "Только общие текстовые записи, без чатов и файлов."
                : "Включены история, фото, файлы, названия пространств, память и навыки. Без заданий с кодом, расписаний, системных инструкций и настроек API."}
            </p>
            <small>
              До 15 МБ на архив. Это не полная резервная копия сервера. Секреты,
              которые вы сами вставили в текст или файлы, сохранятся.
            </small>
          </>
        )}
        <label>
          {reading ? "Пароль архива" : "Новый пароль архива · от 12 символов"}
          <input
            ref={password}
            type="password"
            autoComplete="new-password"
            maxLength={512}
            onChange={reset}
          />
        </label>
        {!reading && (
          <label>
            Повторите пароль
            <input
              ref={repeat}
              type="password"
              autoComplete="new-password"
              maxLength={512}
              onChange={reset}
            />
          </label>
        )}
        <small className="tr-hint">
          <LockKeyhole />
          Шифрование выполняет сервер. Используйте отдельную длинную фразу, не
          пароль входа. Восстановить её нельзя.
        </small>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {review && <Summary review={review} />}
        {!review && (
          <button
            type="button"
            className="tr-main"
            disabled={reading ? !file : scope === "chat" && !chatId}
            onClick={() => run(reading ? "preview" : "export")}
          >
            {reading ? (
              <>
                <FileCheck2 />
                Проверить архив
              </>
            ) : (
              <>
                <Download />
                Скачать зашифрованный архив
              </>
            )}
          </button>
        )}
        {review && !review.duplicate && (
          <button
            type="button"
            className="tr-main"
            onClick={() => run("import")}
          >
            <Archive />
            Добавить новые записи
          </button>
        )}
        {review && (
          <button
            type="button"
            onClick={() => {
              clearPasswords();
              reset();
            }}
          >
            Закрыть проверку
          </button>
        )}
        {busy && (
          <p role="status">
            {review
              ? "Добавляем записи…"
              : reading
                ? "Проверяем архив…"
                : "Готовим архив…"}
          </p>
        )}
      </fieldset>
    </div>
  );
}

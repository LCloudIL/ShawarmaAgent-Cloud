import { useEffect, useState } from "react";
import { RefreshCw, Send, ShieldCheck } from "lucide-react";
import "./Approvals.css";

const labels = {
  pending: "Ожидает решения",
  rejected: "Отклонено",
  expired: "Срок истёк",
  sent: "Принято Telegram",
  failed: "Telegram отклонил отправку",
  unknown:
    "Нет подтверждения доставки. Проверьте Telegram, не повторяйте отправку.",
};
type Snapshot = {
  id: string;
  job_id: string | null;
  status: keyof typeof labels;
  seal: string | null;
  can_send: boolean;
  destination: string;
  body: string;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  finished_at: string | null;
};
type Inbox = {
  destination: string | null;
  jobs: { id: string; created_at: string; label: string }[];
  records: Snapshot[];
};
const when = (date: string) => new Date(date).toLocaleString("ru-RU");
const length = (s: string) => Array.from(s).length;
const address = (id: string) => `Личный чат · ${id}`;

async function api(path: string, input?: object) {
  const res = await fetch(path, {
    cache: "no-store",
    redirect: "error",
    ...(input
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      : {}),
  });
  const data = await res.json();
  if (!res.ok)
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : "Проверьте данные запроса.",
    );
  return data;
}

export default function Approvals({ chatId }: { chatId: string }) {
  return (
    <Panel key={chatId} path={"/api/approvals/" + encodeURIComponent(chatId)} />
  );
}

function Panel({ path }: { path: string }) {
  const [data, setData] = useState<Inbox>(),
    [busy, lock] = useState(false),
    [error, fail] = useState(""),
    [notice, report] = useState("");
  const [source, setSource] = useState({ id: "", body: "" }),
    [body, write] = useState("");
  const [agreed, consent] = useState(""),
    [now, tick] = useState(Date.now);
  useEffect(() => {
    let current = true;
    api(path)
      .then((value) => {
        if (current) setData(value);
      })
      .catch(() => {
        if (current) fail("Не удалось загрузить запросы.");
      });
    const timer = setInterval(() => tick(Date.now()), 5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [path]);
  async function run(action?: () => Promise<void>, sending = false) {
    if (busy) return;
    lock(true);
    fail("");
    report("");
    consent("");
    try {
      if (action) await action();
    } catch (e) {
      fail(
        sending
          ? "Не удалось подтвердить результат. Проверьте журнал и Telegram, не отправляйте повторно."
          : e instanceof Error
            ? e.message
            : "Не удалось выполнить запрос.",
      );
    }
    try {
      setData(await api(path));
      tick(Date.now());
    } catch {
      setData(undefined);
      fail((last) => last || "Обновите журнал для проверки результата.");
    } finally {
      lock(false);
    }
  }
  async function select(id: string) {
    if (
      body &&
      body !== source.body &&
      !window.confirm("Заменить набранный текст?")
    )
      return;
    await run(async () => {
      const value = id
        ? (await api(path + "/jobs/" + encodeURIComponent(id))).body
        : "";
      setSource({ id, body: value });
      write(value);
    });
  }
  const fromJob = source.id && source.body.includes(body) ? source.id : null;
  const pending =
    data?.records.filter(
      (r) => r.status === "pending" && Date.parse(r.expires_at) > now,
    ) || [];
  const history = data?.records.filter((r) => !pending.includes(r)) || [];
  const decide = (row: Snapshot, yes: boolean) => {
    if (!row.seal || (yes && (!row.can_send || row.seal !== agreed))) return;
    void run(async () => {
      const res: { status: keyof typeof labels } = await api(
        `${path}/${row.id}/${yes ? "confirm" : "reject"}`,
        { seal: row.seal, consent: yes },
      );
      report(labels[res.status]);
    }, yes);
  };
  return (
    <div className="seal">
      <div className="sealHeading">
        <strong>
          <ShieldCheck />
          Согласование · Telegram
        </strong>
        <button
          disabled={busy}
          aria-label="Обновить запросы"
          onClick={() => void run()}
        >
          <RefreshCw />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        !error && <p>Загрузка…</p>
      ) : (
        <>
          <div className="sealColumns">
            <section>
              <h3>Новый запрос</h3>
              {!data.destination ? (
                <p>
                  Для отправки нужен токен бота и положительный ID личного чата
                  владельца на сервере. Группы и каналы не поддерживаются.
                </p>
              ) : (
                <>
                  <p>{address(data.destination)}</p>
                  <label>
                    Источник
                    <select
                      disabled={busy}
                      value={source.id}
                      onChange={(e) => void select(e.target.value)}
                    >
                      <option value="">Свой текст</option>
                      {data.jobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {when(j.created_at)} · {j.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Текст сообщения
                    <textarea
                      disabled={busy}
                      rows={6}
                      value={body}
                      onChange={(e) => write(e.target.value)}
                      placeholder="Введите текст или выберите готовый ответ"
                    />
                  </label>
                  <small>
                    {length(body)} / 4096 ·{" "}
                    {fromJob ? "Фрагмент готового ответа" : "Свой текст"}
                  </small>
                  <p>
                    Оставьте нужный фрагмент. Изменённый ответ станет вашим
                    текстом. Проверьте, нет ли личных данных или ключей.
                  </p>
                  <button
                    className="sealMake"
                    disabled={busy || !body.trim() || length(body) > 4096}
                    onClick={() =>
                      void run(async () => {
                        await api(path, { body, job_id: fromJob });
                        write("");
                        setSource({ id: "", body: "" });
                        report(
                          "Запрос создан на 15 минут. Ничего не отправлено.",
                        );
                      })
                    }
                  >
                    Создать запрос без отправки
                  </button>
                </>
              )}
            </section>
            <section>
              <h3>На проверке · {pending.length}</h3>
              {!pending.length && (
                <p>
                  Нет активных запросов. Отправка возможна только после проверки
                  и вашего подтверждения.
                </p>
              )}
              {pending.map((r) => (
                <div className="sealReview" key={r.id}>
                  <strong>{address(r.destination)}</strong>
                  <small>
                    {r.job_id ? "Из ответа" : "Черновик"} · до{" "}
                    {when(r.expires_at)}
                  </small>
                  <pre dir="auto" translate="no">
                    {r.body}
                  </pre>
                  <small>
                    {length(r.body)} зн. · Без вложений и предпросмотра ссылок
                  </small>
                  {r.can_send ? (
                    <label className="sealCheck">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={agreed === r.seal}
                        onChange={(e) =>
                          consent(e.target.checked ? r.seal || "" : "")
                        }
                      />
                      Разрешаю один раз отправить весь текст выше в указанный
                      личный чат Telegram.
                    </label>
                  ) : (
                    <p>
                      Адресат, бот или данные изменились. Отклоните запрос и
                      создайте новый.
                    </p>
                  )}
                  <div className="sealActions">
                    <button disabled={busy} onClick={() => decide(r, false)}>
                      Отклонить
                    </button>
                    <button
                      className="primary"
                      disabled={
                        busy || !r.can_send || !r.seal || agreed !== r.seal
                      }
                      onClick={() => decide(r, true)}
                    >
                      <Send />
                      Отправить
                    </button>
                  </div>
                </div>
              ))}
            </section>
          </div>
          <section className="sealHistory">
            <h3>Журнал · последние решения и истёкшие запросы</h3>
            {!history.length && (
              <p>Здесь появятся результаты. Повторных попыток нет.</p>
            )}
            {history.map((r) => (
              <details key={r.id}>
                <summary>
                  {labels[r.status === "pending" ? "expired" : r.status]} ·{" "}
                  {when(r.created_at)}
                </summary>
                <p>
                  {address(r.destination)} · № {r.id.slice(0, 8)}
                  {r.job_id
                    ? " · ответ № " + r.job_id.slice(0, 8)
                    : " · черновик"}
                </p>
                <small>
                  Создано: {when(r.created_at)} · Срок: {when(r.expires_at)}
                  {r.decided_at &&
                    ` · ${r.status === "rejected" ? "Отклонено" : "Одобрено"}: ${when(r.decided_at)}`}
                  {r.finished_at && ` · Завершено: ${when(r.finished_at)}`}
                </small>
                <pre dir="auto" translate="no">
                  {r.body}
                </pre>
              </details>
            ))}
          </section>
        </>
      )}
    </div>
  );
}

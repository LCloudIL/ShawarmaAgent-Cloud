import { useEffect, useState } from "react";
import { Bell, Send } from "lucide-react";
import "./Notifications.css";

const states = {
  pending: "Отправка",
  sent: "Принято сервисом",
  failed: "Ошибка",
  expired: "Подписка истекла",
};
type Settings = {
  publicKey: string | null;
  telegram: boolean;
  telegramReady: boolean;
  devices: string[];
  records: {
    channel: string;
    state: keyof typeof states;
    attempted_at: string;
  }[];
};
type Device = {
  registration?: ServiceWorkerRegistration;
  endpoint?: string;
  enabled: boolean;
};

async function device(settings: Settings): Promise<Device> {
  if (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  ) {
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const endpoint = (await registration?.pushManager.getSubscription())
        ?.endpoint;
      if (!endpoint) return { registration, enabled: false };
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(endpoint),
      );
      const id = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      return { registration, endpoint, enabled: settings.devices.includes(id) };
    } catch {
      /* Private browsing can block PushManager. */
    }
  }
  return { enabled: false };
}

export default function Notifications({ chatId }: { chatId: string }) {
  if (!chatId) return <p className="tn-notify">Сначала начните чат.</p>;
  return (
    <Panel
      key={chatId}
      url={"/api/notifications/" + encodeURIComponent(chatId)}
    />
  );
}

function Panel({ url }: { url: string }) {
  const [data, setData] = useState<{ settings: Settings; local: Device }>();
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    (async () => {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw Error();
      const settings: Settings = await response.json();
      const local = await device(settings);
      if (active) setData({ settings, local });
    })()
      .catch(() => {
        if (active) setError("Не удалось загрузить настройки.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [url, revision]);

  async function save(
    channel: "push" | "telegram",
    enabled: boolean,
    all = false,
  ) {
    if (!data || busy) return;
    const { local, settings } = data;
    setBusy(true);
    setError("");
    try {
      let details: object = {};
      if (channel === "push" && !all) {
        if (enabled) {
          if ((await Notification.requestPermission()) !== "granted") {
            setError(
              "Разрешите уведомления для этого сайта в настройках браузера.",
            );
            return;
          }
          const raw = atob(
            settings.publicKey!.replace(/-/g, "+").replace(/_/g, "/"),
          );
          const sub = await local.registration!.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)),
          });
          details = { endpoint: sub.endpoint, ...sub.toJSON().keys };
        } else details = { endpoint: local.endpoint };
      }
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, enabled, ...details }),
      });
      if (!response.ok) {
        if (response.status === 422 && channel === "push") {
          setError("Этот сервис Push или формат подписки не поддерживается.");
          return;
        }
        throw Error();
      }
      reload((r) => r + 1);
    } catch {
      setError(
        "Не удалось изменить настройку. Проверьте соединение и разрешения.",
      );
    } finally {
      setBusy(false);
    }
  }
  const s = data?.settings,
    d = data?.local;
  const pushHint = !s?.publicKey
    ? "Не настроено на сервере"
    : !d?.registration?.active
      ? "Недоступно. На iPhone откройте приложение с экрана «Домой»."
      : Notification.permission === "denied"
        ? "Заблокировано в браузере"
        : "На этом устройстве";
  return (
    <div className="tn-notify" aria-busy={busy}>
      <p>
        Для этого чата сообщим о завершении задачи или ошибке. Текст чата не
        отправляем.
      </p>
      {s && d && (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={d.enabled}
            disabled={
              busy ||
              (!d.enabled &&
                (!s.publicKey ||
                  !d.registration?.active ||
                  Notification.permission === "denied"))
            }
            onClick={() => save("push", !d.enabled)}
          >
            <Bell />
            <span>
              Push<small>{pushHint}</small>
            </span>
            <i />
          </button>
          {s.devices.length > Number(d.enabled) && (
            <button
              type="button"
              className="tn-clear"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "Отключить Push для этого чата на всех устройствах?",
                  )
                )
                  void save("push", false, true);
              }}
            >
              Отключить Push на всех устройствах ({s.devices.length})
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={s.telegram}
            disabled={busy || (!s.telegram && !s.telegramReady)}
            onClick={() => save("telegram", !s.telegram)}
          >
            <Send />
            <span>
              Telegram
              <small>
                {s.telegramReady
                  ? "В чат, заданный на сервере"
                  : "Не настроено на сервере"}
              </small>
            </span>
            <i />
          </button>
          <details>
            <summary>Последние отправки</summary>
            {!s.records.length && <p>Пока нет отправок.</p>}
            {s.records.map((record, i) => (
              <div className="tn-record" key={i}>
                <time>
                  {new Date(record.attempted_at).toLocaleString("ru-RU", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
                <span>{record.channel === "push" ? "Push" : "Telegram"}</span>
                <span>{states[record.state]}</span>
              </div>
            ))}
          </details>
        </>
      )}
      {busy && !s && <p role="status">Загружаем…</p>}
      {error && <p role="alert">{error}</p>}
      {(s || error) && (
        <button
          className="tn-refresh"
          type="button"
          disabled={busy}
          onClick={() => reload((r) => r + 1)}
        >
          Обновить
        </button>
      )}
    </div>
  );
}

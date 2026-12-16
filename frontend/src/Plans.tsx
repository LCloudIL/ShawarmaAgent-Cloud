import { useEffect, useState } from "react";
type Plan = {
  id: string;
  label: string;
  enabled: boolean;
  connected: boolean;
  available: boolean;
  plan: string | null;
};
export default function Plans({ choose }: { choose: (id: string) => void }) {
  const [accounts, set] = useState<Plan[]>([]),
    [busy, lock] = useState(false),
    [problem, report] = useState(""),
    [prompt, show] = useState(""),
    [models, catalog] = useState<string[]>([]);
  async function refresh() {
    try {
      const r = await fetch("/api/subscriptions", { cache: "no-store" });
      if (!r.ok) throw Error();
      const items: Plan[] = await r.json();
      set(items);
      if (items.find((p) => p.id === "chatgpt")?.connected) show("");
    } catch {
      report("Не удалось обновить статус подписок.");
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (!prompt) return;
    const i = setInterval(refresh, 5000),
      t = setTimeout(() => show(""), 300000);
    return () => {
      clearInterval(i);
      clearTimeout(t);
    };
  }, [prompt]);
  async function auth(name: string, which: "login" | "logout" | "models") {
    if (busy) return;
    if (
      which === "logout" &&
      !confirm("Отключить этот аккаунт для всех чатов и расписаний?")
    )
      return;
    report("");
    lock(true);
    show("");
    catalog([]);
    try {
      const r = await fetch(
        "/api/subscriptions/" + name + "/" + which,
        which === "models" ? {} : { method: "POST" },
      );
      const d = await r.json();
      if (!r.ok) throw Error(d.detail);
      if (which === "login") show(d.authorizationUrl);
      else if (which === "models") catalog(d);
      else {
        if (d.revoked === false)
          report(
            "Локальный вход завершён. Подтвердить отзыв разрешения не удалось. Отключите приложение в настройках ChatGPT.",
          );
        await refresh();
      }
    } catch (e) {
      report(e instanceof Error ? e.message : "Ошибка подключения");
    } finally {
      lock(false);
    }
  }
  return (
    <section className="mp-plans">
      <div className="mp-actions">
        <strong>Подписки</strong>
        <button type="button" onClick={() => void refresh()}>
          Обновить
        </button>
      </div>
      <p>
        Подключения владельца общие для установки. Выбор модели — отдельно для
        каждого чата. Только текст. Действуют квоты и условия тарифа провайдера.
      </p>
      {accounts.map((a) => (
        <div key={a.id} className="planrow">
          <div>
            <strong>{a.label}</strong>
            <p>
              {!a.enabled
                ? "Модуль не включён на сервере"
                : !a.available
                  ? "Нет связи с модулем"
                  : a.connected
                    ? "Подключено"
                    : "Вход не выполнен"}
            </p>
          </div>
          {a.connected && (
            <>
              <button type="button" onClick={() => choose(a.id)}>
                Создать профиль
              </button>
              {a.id === "chatgpt" && (
                <button disabled={busy} onClick={() => auth(a.id, "models")}>
                  Мои модели
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => auth(a.id, "logout")}
              >
                Выйти
              </button>
            </>
          )}
          {a.id === "chatgpt" && a.available && !a.connected && (
            <>
              <small>
                Первое подключение — с компьютера, на котором настроен локальный
                возврат 127.0.0.1:1455 по инструкции SUBSCRIPTIONS.md.
              </small>
              <button
                type="button"
                disabled={busy || !!prompt}
                onClick={() => auth("chatgpt", "login")}
              >
                Подготовить вход
              </button>
            </>
          )}
          {a.id === "copilot" && a.available && !a.connected && (
            <small>
              Войдите через официальный Copilot CLI в контейнере. Инструкция:
              SUBSCRIPTIONS.md
            </small>
          )}
        </div>
      ))}
      {prompt && (
        <div className="pair-device">
          <a href={prompt} target="_blank" rel="noreferrer noopener">
            Continue with ChatGPT ↗
          </a>
          <button type="button" onClick={() => show("")}>
            Закрыть
          </button>
        </div>
      )}
      {models.length > 0 && (
        <p>Доступные ID для профиля: {models.join(" · ")}</p>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}

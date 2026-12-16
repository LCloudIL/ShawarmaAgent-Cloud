import { useEffect, useState } from "react";
type Device = {
  id: string;
  device: string;
  current: boolean;
  expires: number;
  created: number;
  remember: boolean;
};
export default function Devices() {
  const [devices, set] = useState<Device[]>([]),
    [error, warn] = useState("");
  async function load() {
    try {
      const r = await fetch("/api/devices", { cache: "no-store" });
      if (!r.ok) throw Error();
      set(await r.json());
      warn("");
    } catch {
      warn("Не удалось загрузить устройства.");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function revoke(id: string) {
    if (!confirm("Завершить выбранные сеансы? Понадобится повторный вход."))
      return;
    try {
      const r = await fetch("/api/devices/" + id, { method: "DELETE" });
      if (!r.ok) throw Error();
      await load();
    } catch {
      warn("Ошибка отключения.");
    }
  }
  return (
    <div className="stForm">
      <p>
        Вход по паролю и коду Google Authenticator. На доверенном устройстве
        вход сохраняется до 30 дней. Приложение на домашнем экране и обычный
        браузер могут иметь отдельные сеансы.
      </p>
      {devices.map((d) => (
        <div
          key={d.id}
          style={{
            padding: 18,
            border: "1px solid var(--edge)",
            borderRadius: 14,
          }}
        >
          <strong>
            {d.device}
            {d.current ? " · это устройство" : ""}
          </strong>
          <p>Вход: {new Date(d.created * 1000).toLocaleString("ru-RU")}</p>
          <small>
            {d.remember ? "Запомнено" : "Временный вход"} · до{" "}
            {new Date(d.expires * 1000).toLocaleString("ru-RU")}
          </small>
          {!d.current && (
            <button onClick={() => revoke(d.id)}>Завершить сеанс</button>
          )}
        </div>
      ))}
      {error}
      <button disabled={devices.length < 2} onClick={() => revoke("others")}>
        Выйти на всех других устройствах
      </button>
    </div>
  );
}

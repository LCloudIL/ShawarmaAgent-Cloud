import { useRef } from "react";
import { ChevronRight } from "lucide-react";
import { Sheet } from "../ui/components";
import "./secondary.css";
import { layoutDebug } from "../native/viewport";

export type ThemeMode = "system" | "light" | "dark" | "oled" | "retrowave";
export type GlassMode = "glass" | "solid";
export type MotionMode = "smooth" | "reduced";
export type Rc6SheetKey =
  | "mcp"
  | "usage"
  | "soul"
  | "env"
  | "backups"
  | "groups"
  | "helper"
  | "context"
  | "passkeys"
  | "voice"
  | "defaults";

export default function SettingsView({
  open,
  onClose,
  theme,
  onTheme,
  glassMode,
  onGlassMode,
  motionMode,
  onMotionMode,
  model,
  browserEnabled,
  computeEnabled,
  warnings,
  onOpenStudioPage,
  onOpenSheet,
  onOpenPlatform,
  onLogout,
}: {
  open: boolean;
  onClose: () => void;
  theme: ThemeMode;
  onTheme: (t: ThemeMode) => void;
  glassMode: GlassMode;
  onGlassMode: (m: GlassMode) => void;
  motionMode: MotionMode;
  onMotionMode: (m: MotionMode) => void;
  model: string;
  browserEnabled?: boolean;
  computeEnabled?: boolean;
  warnings?: string[];
  onOpenStudioPage: (page: number) => void;
  onOpenSheet: (sheet: Rc6SheetKey) => void;
  onOpenPlatform: () => void;
  onLogout: () => void;
}) {
  const offset = useRef(0);
  function link(
    title: string,
    target: Rc6SheetKey | number,
    value?: string,
    id?: string,
  ) {
    const key = id || String(target);
    return (
      <button
        type="button"
        className="d2s-row"
        key={key}
        data-testid={`settings-${key}`}
        onClick={(e) => {
          offset.current =
            e.currentTarget.closest(".d2s-prefs")?.parentElement?.scrollTop ||
            0;
          if (typeof target === "number") onOpenStudioPage(target);
          else onOpenSheet(target);
        }}
      >
        <span>{title}</span>
        <small>{value}</small>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    );
  }
  function platformLink(title: string, value: string, id: string) {
    return (
      <button
        type="button"
        className="d2s-row"
        key={id}
        data-testid={`settings-${id}`}
        onClick={onOpenPlatform}
      >
        <span>{title}</span>
        <small>{value}</small>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    );
  }
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Настройки"
      backLabel="Закрыть"
      fullscreen
    >
      <div
        className="d2s-prefs"
        ref={(node) => {
          const scroll = node?.parentElement;
          if (node && open && scroll && offset.current) {
            scroll.scrollTop = offset.current;
            offset.current = 0;
          }
        }}
      >
        {warnings?.length ? (
          <section>
            <h2>Требует внимания</h2>
            {warnings.map((w, i) =>
              link("Несогласованный профиль", 15, w, `warning-${i}`),
            )}
          </section>
        ) : null}
        <section>
          <h2>Внешний вид</h2>
          <div className="d2s-preview" aria-label="Пример сообщения">
            <span>Что у меня сегодня в планах?</span>
          </div>
          <Choice
            title="Тема"
            value={theme}
            change={onTheme}
            labels={{
              system: "Авто",
              light: "Светлая",
              dark: "Тёмная",
              oled: "OLED",
              retrowave: "Retrowave",
            }}
          />
          <Choice
            title="Фон"
            value={glassMode}
            change={onGlassMode}
            labels={{ glass: "Liquid Glass", solid: "Непрозрачный" }}
          />
          <Choice
            title="Движение"
            value={motionMode}
            change={onMotionMode}
            labels={{ smooth: "Плавное", reduced: "Минимум" }}
          />
        </section>
        <section>
          <h2>Модели · глобально</h2>
          {link(
            "Провайдеры и API-ключи",
            3,
            model || "Не настроено",
            "providers",
          )}
          {link("Группы и резервные модели", "groups")}
          {link("Модель помощника и сжатие контекста", "helper")}
          {link("Аналитика расходов", "usage")}
        </section>
        <section>
          <h2>Поведение · глобально</h2>
          {link("Характер и правила агента", "soul", "Душа")}
          {link(
            "Настройки по умолчанию · глобально",
            "defaults",
            "Модель и поведение новых чатов",
            "chat-defaults",
          )}
          {link("Навыки и память чата", "context")}
          {link("Суб-агенты и команды", 2, "Специалисты, глобально и для чатов", "agents")}
          {link("Субагенты · параллельные сессии", 18, "Рой и синтез", "swarm")}
          {link("Голосовой режим", "voice", "ASR / TTS")}
          {link("Уведомления", 6, "Push, Telegram")}
        </section>
        <section>
          <h2>Платформа · глобально</h2>
          {platformLink(
            "Разрешения и интернет",
            "Политики, режимы сети",
            "platform",
          )}
          {platformLink(
            "Терминал, задачи и состояние",
            "Runner, 24/7, health",
            "platform-terminal",
          )}
        </section>
        <section>
          <h2>Данные · глобально</h2>
          {link("MCP-серверы", "mcp")}
          {link("Интеграции", 21, "Telegram, вебхуки", "integrations")}
          {link("Переменные окружения", "env", ".env")}
          {link("Резервные копии", "backups")}
          {link("Перенос данных", 11, ".pwabackup, .minisbak")}
          {link(
            "Состояние сервера",
            15,
            `Linux: ${computeEnabled ? "вкл." : "выкл."} · Browser: ${browserEnabled ? "вкл." : "выкл."}`,
          )}
        </section>
        <section>
          <h2>Учётная запись</h2>
          <div className="d2s-row">
            Профиль<small>Владелец</small>
          </div>
          {link("Face ID / Passkeys", "passkeys")}
          {link("Доверенные устройства", 12, "30 дней")}
          <div className="d2s-row">
            ShawarmaAgent CLOUD<small>Design 2 · 2.0.0-rc.5-public · {layoutDebug()}</small>
          </div>
        </section>
        <button
          type="button"
          className="d2s-action d2s-error"
          onClick={() => {
            onClose();
            onLogout();
          }}
        >
          Выйти из кабинета
        </button>
      </div>
    </Sheet>
  );
}

function Choice<T extends string>({
  title,
  labels,
  value,
  change,
}: {
  title: string;
  labels: Record<T, string>;
  value: T;
  change: (v: T) => void;
}) {
  const keys = Object.keys(labels) as T[];
  return (
    <div className="d2s-choice">
      <span>{title}</span>
      <div role="tablist" aria-label={title}>
        {keys.map((key, i) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={key === value}
            tabIndex={key === value ? 0 : -1}
            onClick={() => change(key)}
            onKeyDown={(e) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                return;
              e.preventDefault();
              const n =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? keys.length - 1
                    : (i + (e.key === "ArrowRight" ? 1 : -1) + keys.length) %
                      keys.length;
              e.currentTarget.parentElement
                ?.querySelectorAll("button")
                [n]?.focus();
              change(keys[n]);
            }}
          >
            {labels[key]}
          </button>
        ))}
      </div>
    </div>
  );
}

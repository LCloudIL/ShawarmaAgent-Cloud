import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Download,
  Fingerprint,
  HardDrive,
  Heart,
  Info,
  KeyRound,
  Layers,
  LogOut,
  Mic,
  Monitor,
  Plug,
  Share2,
  Smartphone,
  Wand2,
} from "lucide-react";
import { Row, Section, SegmentedControl, Sheet } from "./ui/components";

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
  | "voice";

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
  onLogout: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Настройки"
      backLabel="Закрыть"
      fullscreen
    >
      <div className="sa-screen-enter" style={{ display: "grid", gap: 4 }}>
        {/* Telegram-style Owner Profile Card */}
        <Section>
          <Row
            icon={
              <img
                src="/wrap.png"
                alt=""
                style={{ width: 34, height: 34, borderRadius: 10 }}
              />
            }
            iconBg="transparent"
            title={<strong>Владелец ShawarmaAgent</strong>}
            subtitle={`Модель: ${model || "не настроена"} · ${computeEnabled ? "Linux ON" : "Linux OFF"} · ${browserEnabled ? "Browser ON" : "Browser OFF"}`}
            value={<span className="ios-badge accent">2.0 RC5 public</span>}
          />
        </Section>

        {warnings && warnings.length > 0 && (
          <Section title="Требует внимания">
            {warnings.map((w, i) => (
              <Row
                key={i}
                icon={<Activity />}
                iconBg="var(--ios-orange)"
                title="Несогласованный профиль"
                subtitle={w}
                chevron
                onClick={() => onOpenStudioPage(15)}
              />
            ))}
          </Section>
        )}

        <Section
          title="Оформление и физика"
          footer="Выбирай тему (включая чистый чёрный OLED), эффекты Liquid Glass и пружинные анимации раздельно."
        >
          <div style={{ padding: "10px 14px", display: "grid", gap: 10 }}>
            <SegmentedControl<ThemeMode>
              label="Тема оформления"
              value={theme}
              onChange={onTheme}
              options={[
                { value: "system", label: "Авто" },
                { value: "light", label: "Светлая" },
                { value: "dark", label: "Тёмная" },
                { value: "oled", label: "OLED" },
                { value: "retrowave", label: "Retrowave" },
              ]}
            />
            <SegmentedControl<GlassMode>
              label="Эффекты стекла"
              value={glassMode}
              onChange={onGlassMode}
              options={[
                { value: "glass", label: "Liquid Glass" },
                { value: "solid", label: "Непрозрачный" },
              ]}
            />
            <SegmentedControl<MotionMode>
              label="Анимации и переходы"
              value={motionMode}
              onChange={onMotionMode}
              options={[
                { value: "smooth", label: "Плавные пружины" },
                { value: "reduced", label: "Уменьшенные" },
              ]}
            />
          </div>
        </Section>

        <Section title="ИИ, провайдеры и расходы">
          <Row
            icon={<KeyRound />}
            iconBg="#0088ff"
            title="Провайдеры и API-ключи"
            subtitle="OpenAI, Anthropic + Prompt Cache, Gemini, OpenRouter, xAI, Kimi, Copilot, Ollama"
            value={model || undefined}
            chevron
            onClick={() => onOpenStudioPage(3)}
            testId="settings-providers"
          />
          <Row
            icon={<Layers />}
            iconBg="#6155f5"
            title="Группы моделей и авто-фаллбэк"
            subtitle="Резервные провайдеры + Vision-резолвер для картинок"
            chevron
            onClick={() => onOpenSheet("groups")}
            testId="settings-groups"
          />
          <Row
            icon={<Wand2 />}
            iconBg="#af52de"
            title="Helper-модель и сжатие контекста"
            subtitle="Быстрая модель для автоназваний, сжатия истории и текста"
            chevron
            onClick={() => onOpenSheet("helper")}
            testId="settings-helper"
          />
          <Row
            icon={<BarChart3 />}
            iconBg="#34c759"
            title="Аналитика расходов"
            subtitle="Графики по дням, моделям и экономия на Prompt Caching"
            chevron
            onClick={() => onOpenSheet("usage")}
            testId="settings-usage"
          />
        </Section>

        <Section title="Личность, навыки и голос">
          <Row
            icon={<Heart />}
            iconBg="#ff2d55"
            title="«Душа» агента"
            subtitle="Характер, тон общения, язык и постоянные правила"
            chevron
            onClick={() => onOpenSheet("soul")}
            testId="settings-soul"
          />
          <Row
            icon={<BookOpen />}
            iconBg="#ff8d28"
            title="Навыки (SKILL.md) и память чата"
            subtitle="Импорт из OpenMinis/MinisSkills и точечное включение на чат"
            chevron
            onClick={() => onOpenSheet("context")}
            testId="settings-context"
          />
          <Row
            icon={<Mic />}
            iconBg="#0088ff"
            title="Голосовой режим (ASR / TTS)"
            subtitle="Whisper, Groq, Deepgram, ElevenLabs + детектор пауз VAD"
            chevron
            onClick={() => onOpenSheet("voice")}
            testId="settings-voice"
          />
        </Section>

        <Section title="Подключения и окружение">
          <Row
            icon={<Plug />}
            iconBg="#6155f5"
            title="MCP-серверы"
            subtitle="Удалённые HTTP/SSE MCP, импорт JSON и переключение на чат"
            chevron
            onClick={() => onOpenSheet("mcp")}
            testId="settings-mcp"
          />
          <Row
            icon={<Share2 />}
            iconBg="#00c3d0"
            title="Интеграции"
            subtitle="Telegram, вебхуки и внешние подключения"
            chevron
            onClick={() => onOpenStudioPage(21)}
            testId="settings-integrations"
          />
          <Row
            icon={<KeyRound />}
            iconBg="#ff8d28"
            title="Переменные окружения (.env)"
            subtitle="Зашифрованные секреты для Linux-песочницы и навыков"
            chevron
            onClick={() => onOpenSheet("env")}
            testId="settings-env"
          />
          <Row
            icon={<Bell />}
            iconBg="#ff383c"
            title="Уведомления"
            subtitle="Web Push и Telegram"
            chevron
            onClick={() => onOpenStudioPage(6)}
          />
        </Section>

        <Section title="Безопасность, бэкапы и сервер">
          <Row
            icon={<Fingerprint />}
            iconBg="#34c759"
            title="Face ID / Passkeys"
            subtitle="Быстрый биометрический вход через WebAuthn"
            chevron
            onClick={() => onOpenSheet("passkeys")}
            testId="settings-passkeys"
          />
          <Row
            icon={<Smartphone />}
            iconBg="#0088ff"
            title="Доверенные устройства"
            subtitle="Сеансы входа на 30 дней"
            chevron
            onClick={() => onOpenStudioPage(12)}
          />
          <Row
            icon={<HardDrive />}
            iconBg="#00c3d0"
            title="Центр резервных копий"
            subtitle="Выбор категорий, история снимков и восстановление"
            chevron
            onClick={() => onOpenSheet("backups")}
            testId="settings-backups"
          />
          <Row
            icon={<Download />}
            iconBg="#6155f5"
            title="Перенос данных (.pwabackup / .minisbak)"
            subtitle="Импорт архива из iOS ShawarmaAgent и экспорт"
            chevron
            onClick={() => onOpenStudioPage(11)}
          />
          <Row
            icon={<Monitor />}
            iconBg="#ff8d28"
            title="Состояние сервера"
            subtitle="PostgreSQL, Redis, задачи, диагностика профилей"
            chevron
            onClick={() => onOpenStudioPage(15)}
          />
        </Section>

        <Section title="О приложении">
          <Row
            icon={<Info />}
            iconBg="#8e8e93"
            title="ShawarmaAgentCLOUD"
            subtitle="Telegram × Apple Liquid Glass UI"
            value="2.0.0-rc.5-public"
          />
        </Section>

        <Section>
          <Row
            icon={<LogOut />}
            iconBg="#ff383c"
            title={
              <span style={{ color: "var(--ios-red)", fontWeight: 600 }}>
                Выйти из кабинета
              </span>
            }
            onClick={() => {
              onClose();
              onLogout();
            }}
          />
        </Section>
      </div>
    </Sheet>
  );
}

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
      title="Settings"
      backLabel="Close"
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
            title={<strong>ShawarmaAgent owner</strong>}
            subtitle={`Model: ${model || "not configured"} · ${computeEnabled ? "Linux ON" : "Linux OFF"} · ${browserEnabled ? "Browser ON" : "Browser OFF"}`}
            value={<span className="ios-badge accent">2.0 RC5 public</span>}
          />
        </Section>

        {warnings && warnings.length > 0 && (
          <Section title="Needs attention">
            {warnings.map((w, i) => (
              <Row
                key={i}
                icon={<Activity />}
                iconBg="var(--ios-orange)"
                title="Inconsistent profile"
                subtitle={w}
                chevron
                onClick={() => onOpenStudioPage(15)}
              />
            ))}
          </Section>
        )}

        <Section
          title="Appearance and physics"
          footer="Choose the theme (including pure black OLED), Liquid Glass effects, and spring animations separately."
        >
          <div style={{ padding: "10px 14px", display: "grid", gap: 10 }}>
            <SegmentedControl<ThemeMode>
              label="Theme"
              value={theme}
              onChange={onTheme}
              options={[
                { value: "system", label: "Auto" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                { value: "oled", label: "OLED" },
                { value: "retrowave", label: "Retrowave" },
              ]}
            />
            <SegmentedControl<GlassMode>
              label="Glass effects"
              value={glassMode}
              onChange={onGlassMode}
              options={[
                { value: "glass", label: "Liquid Glass" },
                { value: "solid", label: "Opaque" },
              ]}
            />
            <SegmentedControl<MotionMode>
              label="Animations and transitions"
              value={motionMode}
              onChange={onMotionMode}
              options={[
                { value: "smooth", label: "Smooth springs" },
                { value: "reduced", label: "Reduced" },
              ]}
            />
          </div>
        </Section>

        <Section title="AI, providers, and costs">
          <Row
            icon={<KeyRound />}
            iconBg="#0088ff"
            title="Providers and API keys"
            subtitle="OpenAI, Anthropic + Prompt Cache, Gemini, OpenRouter, xAI, Kimi, Copilot, Ollama"
            value={model || undefined}
            chevron
            onClick={() => onOpenStudioPage(3)}
            testId="settings-providers"
          />
          <Row
            icon={<Layers />}
            iconBg="#6155f5"
            title="Model groups and auto-fallback"
            subtitle="Backup providers + Vision resolver for images"
            chevron
            onClick={() => onOpenSheet("groups")}
            testId="settings-groups"
          />
          <Row
            icon={<Wand2 />}
            iconBg="#af52de"
            title="Helper model and context compression"
            subtitle="Fast model for auto-titles, history compression, and text"
            chevron
            onClick={() => onOpenSheet("helper")}
            testId="settings-helper"
          />
          <Row
            icon={<BarChart3 />}
            iconBg="#34c759"
            title="Cost analytics"
            subtitle="Charts by day and model, and Prompt Caching savings"
            chevron
            onClick={() => onOpenSheet("usage")}
            testId="settings-usage"
          />
        </Section>

        <Section title="Personality, skills, and voice">
          <Row
            icon={<Heart />}
            iconBg="#ff2d55"
            title="Agent 'soul'"
            subtitle="Character, tone of communication, language, and standing rules"
            chevron
            onClick={() => onOpenSheet("soul")}
            testId="settings-soul"
          />
          <Row
            icon={<BookOpen />}
            iconBg="#ff8d28"
            title="Skills (SKILL.md) and chat memory"
            subtitle="Import from OpenMinis/MinisSkills and per-chat enabling"
            chevron
            onClick={() => onOpenSheet("context")}
            testId="settings-context"
          />
          <Row
            icon={<Mic />}
            iconBg="#0088ff"
            title="Voice mode (ASR / TTS)"
            subtitle="Whisper, Groq, Deepgram, ElevenLabs + VAD pause detector"
            chevron
            onClick={() => onOpenSheet("voice")}
            testId="settings-voice"
          />
        </Section>

        <Section title="Connections and environment">
          <Row
            icon={<Plug />}
            iconBg="#6155f5"
            title="MCP servers"
            subtitle="Remote HTTP/SSE MCP, JSON import, and per-chat toggling"
            chevron
            onClick={() => onOpenSheet("mcp")}
            testId="settings-mcp"
          />
          <Row
            icon={<Share2 />}
            iconBg="#00c3d0"
            title="Integrations"
            subtitle="Telegram, webhooks, and external connections"
            chevron
            onClick={() => onOpenStudioPage(21)}
            testId="settings-integrations"
          />
          <Row
            icon={<KeyRound />}
            iconBg="#ff8d28"
            title="Environment variables (.env)"
            subtitle="Encrypted secrets for the Linux sandbox and skills"
            chevron
            onClick={() => onOpenSheet("env")}
            testId="settings-env"
          />
          <Row
            icon={<Bell />}
            iconBg="#ff383c"
            title="Notifications"
            subtitle="Web Push and Telegram"
            chevron
            onClick={() => onOpenStudioPage(6)}
          />
        </Section>

        <Section title="Security, backups, and server">
          <Row
            icon={<Fingerprint />}
            iconBg="#34c759"
            title="Face ID / Passkeys"
            subtitle="Fast biometric sign-in via WebAuthn"
            chevron
            onClick={() => onOpenSheet("passkeys")}
            testId="settings-passkeys"
          />
          <Row
            icon={<Smartphone />}
            iconBg="#0088ff"
            title="Trusted devices"
            subtitle="30-day sign-in sessions"
            chevron
            onClick={() => onOpenStudioPage(12)}
          />
          <Row
            icon={<HardDrive />}
            iconBg="#00c3d0"
            title="Backup center"
            subtitle="Category selection, snapshot history, and restore"
            chevron
            onClick={() => onOpenSheet("backups")}
            testId="settings-backups"
          />
          <Row
            icon={<Download />}
            iconBg="#6155f5"
            title="Data transfer (.pwabackup / .minisbak)"
            subtitle="Import an archive from iOS ShawarmaAgent, and export"
            chevron
            onClick={() => onOpenStudioPage(11)}
          />
          <Row
            icon={<Monitor />}
            iconBg="#ff8d28"
            title="Server status"
            subtitle="PostgreSQL, Redis, tasks, profile diagnostics"
            chevron
            onClick={() => onOpenStudioPage(15)}
          />
        </Section>

        <Section title="About">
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
                Sign out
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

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
      title="Settings"
      backLabel="Close"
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
            <h2>Needs attention</h2>
            {warnings.map((w, i) =>
              link("Inconsistent profile", 15, w, `warning-${i}`),
            )}
          </section>
        ) : null}
        <section>
          <h2>Appearance</h2>
          <div className="d2s-preview" aria-label="Sample message">
            <span>What do I have planned today?</span>
          </div>
          <Choice
            title="Theme"
            value={theme}
            change={onTheme}
            labels={{
              system: "Auto",
              light: "Light",
              dark: "Dark",
              oled: "OLED",
              retrowave: "Retrowave",
            }}
          />
          <Choice
            title="Background"
            value={glassMode}
            change={onGlassMode}
            labels={{ glass: "Liquid Glass", solid: "Solid" }}
          />
          <Choice
            title="Motion"
            value={motionMode}
            change={onMotionMode}
            labels={{ smooth: "Smooth", reduced: "Minimal" }}
          />
        </section>
        <section>
          <h2>Models · global</h2>
          {link(
            "Providers and API keys",
            3,
            model || "Not configured",
            "providers",
          )}
          {link("Groups and fallback models", "groups")}
          {link("Helper model and context compression", "helper")}
          {link("Spending analytics", "usage")}
        </section>
        <section>
          <h2>Behavior · global</h2>
          {link("Agent character and rules", "soul", "Soul")}
          {link(
            "Default settings · global",
            "defaults",
            "Model and behavior for new chats",
            "chat-defaults",
          )}
          {link("Chat skills and memory", "context")}
          {link("Sub-agents and teams", 2, "Specialists, globally and per chat", "agents")}
          {link("Sub-agents · parallel sessions", 18, "Swarm and synthesis", "swarm")}
          {link("Voice mode", "voice", "ASR / TTS")}
          {link("Notifications", 6, "Push, Telegram")}
        </section>
        <section>
          <h2>Platform · global</h2>
          {platformLink(
            "Permissions and internet",
            "Policies, network modes",
            "platform",
          )}
          {platformLink(
            "Terminal, tasks, and status",
            "Runner, 24/7, health",
            "platform-terminal",
          )}
        </section>
        <section>
          <h2>Data · global</h2>
          {link("MCP servers", "mcp")}
          {link("Integrations", 21, "Telegram, webhooks", "integrations")}
          {link("Environment variables", "env", ".env")}
          {link("Backups", "backups")}
          {link("Data transfer", 11, ".pwabackup, .minisbak")}
          {link(
            "Server status",
            15,
            `Linux: ${computeEnabled ? "on" : "off"} · Browser: ${browserEnabled ? "on" : "off"}`,
          )}
        </section>
        <section>
          <h2>Account</h2>
          <div className="d2s-row">
            Profile<small>Owner</small>
          </div>
          {link("Face ID / Passkeys", "passkeys")}
          {link("Trusted devices", 12, "30 days")}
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
          Sign out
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

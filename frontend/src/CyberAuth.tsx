import { FormEvent, useRef, useState } from "react";
import { Fingerprint, KeyRound, Lock, ShieldCheck, Sparkles, Terminal } from "lucide-react";
import VoiceOrb from "./native/VoiceOrb";
import { isReducedMotion } from "./native/motion";
import "./CyberAuth.css";

type SetupInfo = { secret: string; qr: string };

export default function CyberAuth({
  mode,
  setupData,
  password,
  setPassword,
  code,
  setCode,
  remember,
  setRemember,
  busy,
  error,
  passkeyAvailable,
  onSubmit,
  onPasskey,
}: {
  mode: "login" | "setup";
  setupData?: SetupInfo | null;
  password: string;
  setPassword: (v: string) => void;
  code: string;
  setCode: (v: string) => void;
  remember: boolean;
  setRemember: (v: boolean) => void;
  busy: boolean;
  error: string;
  passkeyAvailable: boolean;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onPasskey: () => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [orbEnergy, setOrbEnergy] = useState(0.26);

  function bumpEnergy(v = 0.65) {
    setOrbEnergy(v);
    window.setTimeout(() => setOrbEnergy((cur) => (cur > 0.3 ? 0.28 : cur)), 340);
  }

  function handleMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    if (isReducedMotion()) return;
    const card = cardRef.current;
    if (!card || window.matchMedia("(pointer: coarse)").matches) return;
    const rect = card.getBoundingClientRect();
    const rx = ((e.clientY - rect.top) / rect.height - 0.5) * -6;
    const ry = ((e.clientX - rect.left) / rect.width - 0.5) * 6;
    card.style.transform = `perspective(960px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
  }

  function handleMouseLeave() {
    if (cardRef.current) cardRef.current.style.transform = "";
  }

  return (
    <div className="cyber-auth-root" data-testid="cyber-auth">
      <div className="cyber-grid-floor" aria-hidden="true">
        <div className="cyber-grid-plane" />
      </div>
      <div className="cyber-aurora a1" aria-hidden="true" />
      <div className="cyber-aurora a2" aria-hidden="true" />
      <div className="cyber-scanlines" aria-hidden="true" />

      <div
        ref={cardRef}
        className={`cyber-card${error ? " shake" : ""}`}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        <div className="cyber-card-inner">
          <div className="cyber-hud-bar">
            <span className="cyber-hud-chip">
              <span className="cyber-pulse-dot" />
              {mode === "setup" ? "OWNER INIT // 2FA" : "NEURAL ACCESS // AES-256"}
            </span>
            <span className="cyber-hud-ver">v2.0 LIQUID</span>
          </div>

          <div className="cyber-hero">
            <div className="cyber-orb-stage">
              <VoiceOrb
                size={112}
                level={busy ? 0.92 : orbEnergy}
                palette="cyber"
                active={true}
              />
              <span className="cyber-orb-ring" aria-hidden="true" />
              <span className="cyber-orb-ring r2" aria-hidden="true" />
              <div className="cyber-orb-emblem" aria-hidden="true">
                {mode === "setup" ? <ShieldCheck size={22} /> : <Sparkles size={22} />}
              </div>
            </div>
            <h1 className="cyber-title">
              {mode === "setup" ? "Node activation" : "ShawarmaAgentCLOUD"}
            </h1>
            <p className="cyber-subtitle">
              {mode === "setup"
                ? "Link a one-time code generator — after that, access will open only to the owner."
                : "A personal autonomous AI cluster with a Linux sandbox, a live browser, and encrypted key storage."}
            </p>
          </div>

          {mode === "setup" && setupData && (
            <div className="cyber-qr-frame">
              <img src={setupData.qr} alt="QR code for the authenticator app" />
              <code className="cyber-secret-code">{setupData.secret}</code>
            </div>
          )}

          <form className="cyber-form" onSubmit={onSubmit}>
            <div className="cyber-field">
              <label className="cyber-label" htmlFor="cyber-pass">
                <span>Owner password</span>
                <span>AUTH-01</span>
              </label>
              <div className="cyber-input-wrap">
                <span className="cyber-input-icon">
                  <Lock size={17} />
                </span>
                <input
                  id="cyber-pass"
                  name="password"
                  type="password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    bumpEnergy(0.58);
                  }}
                  autoComplete="current-password"
                  required
                />
              </div>
            </div>

            <div className="cyber-field">
              <label className="cyber-label" htmlFor="cyber-totp">
                <span>{mode === "setup" ? "2FA confirmation code" : "Google Authenticator"}</span>
                <span>TOTP-6</span>
              </label>
              <div className="cyber-input-wrap">
                <span className="cyber-input-icon">
                  <KeyRound size={17} />
                </span>
                <input
                  id="cyber-totp"
                  name="code"
                  className="cyber-totp-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  maxLength={6}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                    bumpEnergy(0.75);
                  }}
                  required={mode === "setup"}
                />
              </div>
            </div>

            {mode === "login" && (
              <label className="cyber-remember">
                <input
                  type="checkbox"
                  name="remember"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                <span>Remember this device for 30 days</span>
              </label>
            )}

            {error && (
              <div className="cyber-error" role="alert">
                {error}
              </div>
            )}

            <button className="cyber-submit-btn" type="submit" disabled={busy}>
              <Terminal size={17} />
              <span>
                {mode === "setup"
                  ? busy
                    ? "Activating…"
                    : "Confirm and activate"
                  : busy
                    ? "Checking access…"
                    : "Sign in"}
              </span>
            </button>

            {mode === "login" && passkeyAvailable && (
              <button
                type="button"
                className="cyber-passkey-btn"
                data-testid="passkey-login-btn"
                disabled={busy}
                onClick={onPasskey}
              >
                <Fingerprint size={18} />
                <span>Sign in with Face ID / Passkey</span>
              </button>
            )}
          </form>

          <div className="cyber-footer-meta">
            <span>E2EE VAULT · ZERO-TRUST</span>
            <span>LIQUID GLASS UI</span>
          </div>
        </div>
      </div>
    </div>
  );
}

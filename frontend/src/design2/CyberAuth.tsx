import type { FormEvent } from "react";
import { Fingerprint } from "lucide-react";
import "./secondary.css";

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
  const setup = mode === "setup";
  return (
    <main className="d2s-login" data-testid="cyber-auth">
      <form className="d2s-form" onSubmit={onSubmit} aria-busy={busy}>
        <header>
          <div className="d2s-brand">
            <i aria-hidden="true" /> ShawarmaAgent CLOUD
          </div>
          <h1>{setup ? "Sign-in setup" : "Sign in"}</h1>
        </header>
        {setup && setupData && (
          <section className="d2s-secret">
            Scan the QR code in your authenticator app or enter the key
            manually.
            <img
              src={setupData.qr}
              alt="QR code for the authenticator app"
            />
            <code>{setupData.secret}</code>
          </section>
        )}
        <label>
          Owner password
          <input
            id="cyber-pass"
            name="password"
            type="password"
            placeholder="Password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label>
          Code from the authenticator app
          <input
            id="cyber-totp"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            required={setup}
            maxLength={6}
            value={code}
            onChange={(e) =>
              setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
            }
          />
        </label>
        {!setup && (
          <label className="d2s-check">
            <input
              type="checkbox"
              name="remember"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Remember this device for 30 days
          </label>
        )}
        {error && (
          <div className="d2s-error" role="alert">
            {error}
          </div>
        )}
        <button className="d2s-primary" disabled={busy} type="submit">
          {busy ? "Verifying…" : setup ? "Confirm and activate" : "Sign in"}
        </button>
        {!setup && passkeyAvailable && (
          <button
            className="d2s-action"
            type="button"
            data-testid="passkey-login-btn"
            disabled={busy}
            onClick={onPasskey}
          >
            <Fingerprint aria-hidden="true" /> Sign in with Face ID / Passkey
          </button>
        )}
      </form>
    </main>
  );
}

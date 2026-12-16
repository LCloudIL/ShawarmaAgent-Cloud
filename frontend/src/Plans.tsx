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
      report("Could not refresh the subscription status.");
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
      !confirm("Disconnect this account for all chats and schedules?")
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
            "Local sign-out complete. Revoking the permission could not be confirmed. Disconnect the app in ChatGPT settings.",
          );
        await refresh();
      }
    } catch (e) {
      report(e instanceof Error ? e.message : "Connection error");
    } finally {
      lock(false);
    }
  }
  return (
    <section className="mp-plans">
      <div className="mp-actions">
        <strong>Subscriptions</strong>
        <button type="button" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>
      <p>
        The owner's connections are shared across the installation. Model selection is separate for
        each chat. Text only. Provider quotas and plan terms apply.
      </p>
      {accounts.map((a) => (
        <div key={a.id} className="planrow">
          <div>
            <strong>{a.label}</strong>
            <p>
              {!a.enabled
                ? "Module not enabled on the server"
                : !a.available
                  ? "No connection to the module"
                  : a.connected
                    ? "Connected"
                    : "Not signed in"}
            </p>
          </div>
          {a.connected && (
            <>
              <button type="button" onClick={() => choose(a.id)}>
                Create profile
              </button>
              {a.id === "chatgpt" && (
                <button disabled={busy} onClick={() => auth(a.id, "models")}>
                  My models
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => auth(a.id, "logout")}
              >
                Sign out
              </button>
            </>
          )}
          {a.id === "chatgpt" && a.available && !a.connected && (
            <>
              <small>
                The first connection is from a computer where the local
                callback 127.0.0.1:1455 is configured per the SUBSCRIPTIONS.md instructions.
              </small>
              <button
                type="button"
                disabled={busy || !!prompt}
                onClick={() => auth("chatgpt", "login")}
              >
                Prepare sign-in
              </button>
            </>
          )}
          {a.id === "copilot" && a.available && !a.connected && (
            <small>
              Sign in via the official Copilot CLI in the container. Instructions:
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
            Close
          </button>
        </div>
      )}
      {models.length > 0 && (
        <p>Available IDs for the profile: {models.join(" · ")}</p>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}

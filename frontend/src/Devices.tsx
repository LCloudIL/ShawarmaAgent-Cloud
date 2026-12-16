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
      warn("Could not load devices.");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function revoke(id: string) {
    if (!confirm("End the selected sessions? Signing in again will be required."))
      return;
    try {
      const r = await fetch("/api/devices/" + id, { method: "DELETE" });
      if (!r.ok) throw Error();
      await load();
    } catch {
      warn("Disconnect error.");
    }
  }
  return (
    <div className="stForm">
      <p>
        Sign-in uses a password and a Google Authenticator code. On a trusted device,
        sign-in is kept for up to 30 days. The Home Screen app and a regular
        browser may have separate sessions.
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
            {d.current ? " · this device" : ""}
          </strong>
          <p>Signed in: {new Date(d.created * 1000).toLocaleString("en-US")}</p>
          <small>
            {d.remember ? "Remembered" : "Temporary sign-in"} · until{" "}
            {new Date(d.expires * 1000).toLocaleString("en-US")}
          </small>
          {!d.current && (
            <button onClick={() => revoke(d.id)}>End session</button>
          )}
        </div>
      ))}
      {error}
      <button disabled={devices.length < 2} onClick={() => revoke("others")}>
        Sign out on all other devices
      </button>
    </div>
  );
}

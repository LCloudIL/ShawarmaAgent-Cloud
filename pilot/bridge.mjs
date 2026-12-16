import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execute } from "./engine.mjs";

async function save(path, data) {
  const tmp = path + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(tmp, path);
}
async function run(name, base, launch) {
  const dir = base + "/" + name;
  const flow = JSON.parse(await fs.readFile(dir + "/ready", "utf8"));
  if (Date.now() > flow.expiry) return;
  await fs.rename(dir + "/ready", dir + "/started");
  const ttlMs = ((flow.max_seconds || 900) + 45) * 1000;
  const expiry = setTimeout(() => process.exit(1), ttlMs);
  const browser = await launch();
  try {
    const broker = async (url, meta = null) => {
      const k = dir + "/" + randomUUID();
      await save(
        k + ".request",
        meta
          ? {
              url,
              method: meta.method || "GET",
              headers: meta.headers || {},
              body: meta.body || "",
            }
          : { url },
      );
      for (let n = 0; n < 340; n++) {
        try {
          const s = await fs.readFile(k + ".response", "utf8");
          await fs.unlink(k + ".response");
          const data = JSON.parse(s);
          if (data.blocked) throw Error("blocked");
          return data;
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
        await delay(40);
      }
      throw Error("timeout");
    };
    const control = async (frame, until) => {
      await save(dir + "/frame", frame);
      while (Date.now() < until) {
        try {
          const data = JSON.parse(await fs.readFile(dir + "/command", "utf8"));
          await fs.unlink(dir + "/command");
          if (data.step === frame.step) return data.next;
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
        await fs.access(dir);
        await delay(120);
      }
      return null;
    };
    const hooks =
      flow.interactive || flow.monitor
        ? {
            onStreamFrame: (lf) => save(dir + "/live_frame", lf).catch(() => {}),
            onSaveSession: (st) => save(dir + "/session_save", st).catch(() => {}),
          }
        : null;
    const output = await execute(
      browser,
      flow,
      broker,
      (log) => save(dir + "/progress", log),
      flow.interactive || flow.monitor ? control : null,
      hooks,
    );
    await save(dir + "/result", output);
  } finally {
    await browser.close();
    clearTimeout(expiry);
  }
}
export async function serve(base, launch, once = false) {
  for (;;) {
    for (const name of await fs.readdir(base)) {
      if (!/^[a-f0-9]{32}$/.test(name)) continue;
      try {
        await fs.access(base + "/" + name + "/ready");
      } catch {
        continue;
      }
      try {
        await run(name, base, launch);
        if (once) return;
      } catch (e) {
        if (once) throw e;
        await save(base + "/" + name + "/result", {
          error: "Chromium не запустился. Проверьте настройки контейнера.",
          text: "",
          log: [],
          images: [],
        }).catch(() => {});
      }
    }
    await delay(300);
  }
}

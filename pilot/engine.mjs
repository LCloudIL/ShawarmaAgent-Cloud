// Interactive + automated Playwright browser engine with CDP live screencast,
// safe brokered GET/POST/cookie support, direct keyboard input, and encrypted storageState sessions.
export async function execute(
  browser,
  flow,
  broker,
  emit = async () => {},
  control = null,
  hooks = null,
) {
  const ctxOpts = {
    acceptDownloads: false,
    serviceWorkers: "block",
    viewport: { width: 1366, height: 840 },
    locale: "ru-RU",
  };
  if (flow.storage_state && typeof flow.storage_state === "object") {
    ctxOpts.storageState = flow.storage_state;
  }
  const c = await browser.newContext(ctxOpts);
  c.setDefaultTimeout(7500);
  c.setDefaultNavigationTimeout(16000);

  const hosts = new Set(flow.hosts || []),
    isPublic = flow.policy === "public",
    allowPost = flow.allow_post !== false && Boolean(flow.interactive || flow.monitor || flow.allow_post === true),
    onStreamFrame = typeof hooks?.onStreamFrame === "function" ? hooks.onStreamFrame : null,
    onSaveSession = typeof hooks?.onSaveSession === "function" ? hooks.onSaveSession : null,
    images = [],
    log = [],
    extracts = [];

  let count = 0,
    step = 0,
    page,
    cdp = null,
    lastStreamAt = 0;

  const allowed = (raw) => {
    try {
      const u = new URL(raw);
      return (
        u.protocol === "https:" &&
        (isPublic || hosts.has(u.hostname)) &&
        !u.port &&
        !u.username &&
        !u.password &&
        u.href.length <= 2048
      );
    } catch {
      return false;
    }
  };
  const report = async (message) => {
    log.push(message);
    await emit(log);
  };
  const check = () => {
    if (!allowed(page.url()) || page.isClosed()) throw Error("navigation");
  };

  async function stopScreencast() {
    if (!cdp) return;
    const old = cdp;
    cdp = null;
    try {
      await old.send("Page.stopScreencast");
    } catch {
      /* ignore */
    }
    try {
      await old.detach();
    } catch {
      /* ignore */
    }
  }

  async function startScreencast(targetPage) {
    if (!onStreamFrame || !targetPage || targetPage.isClosed()) return;
    await stopScreencast();
    try {
      const sess = await c.newCDPSession(targetPage);
      cdp = sess;
      sess.on("Page.screencastFrame", async (ev) => {
        try {
          await sess.send("Page.screencastFrameAck", { sessionId: ev.sessionId });
        } catch {
          /* ignore */
        }
        const now = Date.now();
        if (now - lastStreamAt < 150) return;
        lastStreamAt = now;
        try {
          const curUrl = targetPage.url();
          await onStreamFrame({
            frame: ev.data,
            host: curUrl.startsWith("http") ? new URL(curUrl).hostname : "",
            url: curUrl,
            tabs: c.pages().length,
            current: c.pages().indexOf(targetPage),
            ts: now,
            cdp: true,
          });
        } catch {
          /* ignore */
        }
      });
      await sess.send("Page.startScreencast", {
        format: "jpeg",
        quality: 58,
        maxWidth: 1280,
        maxHeight: 800,
        everyNthFrame: 2,
      });
    } catch {
      cdp = null;
    }
  }

  const capture = async () => {
    check();
    if (images.length >= 4) return;
    images.push(
      await page
        .screenshot({
          type: "jpeg",
          quality: 64,
          timeout: 6000,
          mask: [
            page.locator(
              "input[type=password],input[autocomplete=one-time-code]",
            ),
          ],
        })
        .then((x) => x.toString("base64")),
    );
  };
  const target = (sel) => {
    if (
      !sel ||
      sel.includes(">>") ||
      /^(javascript|xpath|text|id|_react|_vue)=/i.test(sel)
    )
      throw Error("CSS");
    return page.locator("css=" + sel).first();
  };
  const open = async (url) => {
    if (!allowed(url)) throw Error("url");
    page = await c.newPage();
    await startScreencast(page);
    const r = await page.goto(url, { waitUntil: "domcontentloaded" });
    if (!r || (r.status() >= 400 && !flow.interactive && !flow.monitor)) throw Error("http");
    check();
  };

  function parseSetCookie(rawHeader, reqUrl) {
    try {
      const u = new URL(reqUrl);
      const parts = String(rawHeader).split(";").map((s) => s.trim());
      const [nameVal, ...attrs] = parts;
      const eq = nameVal.indexOf("=");
      if (eq <= 0) return null;
      const cookie = {
        name: nameVal.slice(0, eq).trim(),
        value: nameVal.slice(eq + 1).trim(),
        domain: u.hostname,
        path: "/",
        secure: true,
      };
      for (const a of attrs) {
        const [k, ...rest] = a.split("=");
        const key = (k || "").trim().toLowerCase();
        const val = rest.join("=").trim();
        if (key === "path" && val) cookie.path = val;
        else if (key === "domain" && val) cookie.domain = val.replace(/^\./, "");
        else if (key === "httponly") cookie.httpOnly = true;
        else if (key === "samesite" && /^(strict|lax|none)$/i.test(val)) {
          cookie.sameSite = val[0].toUpperCase() + val.slice(1).toLowerCase();
        }
      }
      return cookie;
    } catch {
      return null;
    }
  }

  const ALLOWED_METHODS = allowPost
    ? new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])
    : new Set(["GET"]);
  const MAX_REQUESTS = allowPost ? 400 : 120;

  try {
    c.on("page", (p) => {
      p.on("dialog", (d) => d.dismiss().catch(() => {}));
      p.on("download", (d) => d.cancel().catch(() => {}));
      if (c.pages().length > 5) void p.close().catch(() => {});
    });
    await c.routeWebSocket("**/*", (ws) => ws.close());
    await c.route("**/*", async (route) => {
      const r = route.request();
      try {
        const method = r.method().toUpperCase();
        if (
          !ALLOWED_METHODS.has(method) ||
          !allowed(r.url()) ||
          ![
            "document",
            "stylesheet",
            "image",
            "script",
            "font",
            "xhr",
            "fetch",
            "other",
          ].includes(r.resourceType()) ||
          ++count > MAX_REQUESTS
        )
          throw Error("disallowed");

        let obj;
        if (allowPost) {
          const allHeaders = await r.allHeaders().catch(() => r.headers());
          const fwdHeaders = {};
          for (const k of [
            "content-type",
            "accept",
            "cookie",
            "referer",
            "origin",
            "x-csrf-token",
            "x-xsrf-token",
            "x-requested-with",
            "authorization",
          ]) {
            if (allHeaders[k]) fwdHeaders[k] = allHeaders[k];
          }
          const postBuf = r.postDataBuffer();
          obj = await broker(r.url(), {
            method,
            headers: fwdHeaders,
            body: postBuf ? postBuf.toString("base64") : "",
          });
        } else {
          obj = await broker(r.url());
        }

        if (obj.location && !allowed(obj.location)) throw Error("redirect");
        if (Array.isArray(obj.set_cookies) && obj.set_cookies.length) {
          const parsedCookies = obj.set_cookies
            .map((sc) => parseSetCookie(sc, r.url()))
            .filter(Boolean);
          if (parsedCookies.length) {
            await c.addCookies(parsedCookies).catch(() => {});
          }
        }
        const headers = {
          "content-type": obj.mime || "application/octet-stream",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "same-origin",
        };
        if (obj.csp) headers["content-security-policy"] = obj.csp;
        if (obj.location) headers.location = obj.location;
        await route.fulfill({
          status: obj.status,
          headers,
          body: Buffer.from(obj.body || "", "base64"),
        });
      } catch {
        await route.abort("blockedbyclient").catch(() => {});
      }
    });

    await open(flow.url);
    await report("Открыта страница · " + new URL(page.url()).hostname);

    let pending = [...flow.steps];
    const maxMs = (flow.max_seconds || (flow.monitor || flow.interactive ? 900 : 90)) * 1000;
    const idleMs = (flow.manual_idle_seconds || 300) * 1000;
    let until = Date.now() + maxMs;
    let revision = 0,
      manual = false,
      manualCount = 0,
      pausedUntil = 0;
    const total = pending.length;

    while (
      flow.monitor
        ? pending.length > 0 || manual || step === 0
        : flow.interactive
          ? step < 300
          : step < 20
    ) {
      let override = null;
      if (flow.monitor && control) {
        check();
        if (Date.now() >= until) throw Error("timeout");
        const shot = await page.screenshot({
          type: "jpeg",
          quality: 58,
          timeout: 6000,
          mask: [
            page.locator(
              "input[type=password],input[autocomplete=one-time-code]",
            ),
          ],
        });
        const cmd = await control(
          {
            step: revision++,
            manual,
            index: total - pending.length,
            total,
            next: pending[0]?.action || "",
            host: new URL(page.url()).hostname,
            url: page.url(),
            tabs: c.pages().length,
            current: c.pages().indexOf(page),
            expires_in: Math.max(
              0,
              Math.round(((manual ? Math.min(pausedUntil, until) : until) - Date.now()) / 1000),
            ),
            cdp: Boolean(cdp),
            frame: shot.toString("base64"),
          },
          manual ? Math.min(pausedUntil, until) : until,
        );
        if (!cmd) throw Error("manual timeout");
        if (cmd.action === "take") {
          manual = true;
          pausedUntil = Date.now() + idleMs;
          await report("Управление у владельца");
          continue;
        }
        if (cmd.action === "extend") {
          pausedUntil = Date.now() + idleMs;
          until = Math.min(Date.now() + 1800_000, Math.max(until, Date.now() + idleMs));
          await report("Ручное управление продлено");
          continue;
        }
        if (cmd.action === "save_session") {
          pausedUntil = Date.now() + idleMs;
          const st = await c.storageState();
          if (onSaveSession) {
            await onSaveSession({
              name: cmd.value || new URL(page.url()).hostname,
              domain: new URL(page.url()).hostname,
              state: st,
            });
          }
          await report("Сессия браузера сохранена (зашифровано)");
          continue;
        }
        if (cmd.action === "resume") {
          manual = false;
          await report("Автоматизация продолжена");
          if (!pending.length) break;
          continue;
        }
        if (cmd.action === "continue")
          await new Promise((resolve) => setTimeout(resolve, 650));
        if (manual) {
          pausedUntil = Date.now() + idleMs;
          if (++manualCount > 300) throw Error("limit");
          override = cmd;
        } else {
          if (cmd.action !== "continue") throw Error("control");
          if (!pending.length) break;
        }
      }

      if (!flow.monitor && !pending.length && control && Date.now() < until) {
        check();
        const shot = await page.screenshot({
          type: "jpeg",
          quality: 58,
          timeout: 6000,
          mask: [
            page.locator(
              "input[type=password],input[autocomplete=one-time-code]",
            ),
          ],
        });
        const command = await control(
          {
            step,
            frame: shot.toString("base64"),
            tabs: c.pages().length,
            current: c.pages().indexOf(page),
            host: new URL(page.url()).hostname,
            url: page.url(),
            expires_in: Math.max(0, Math.round((until - Date.now()) / 1000)),
            cdp: Boolean(cdp),
          },
          until,
        );
        if (!command || command.action === "finish") break;
        if (command.action === "extend") {
          until = Math.min(Date.now() + 1800_000, until + idleMs);
          continue;
        }
        if (command.action === "save_session") {
          const st = await c.storageState();
          if (onSaveSession) {
            await onSaveSession({
              name: command.value || new URL(page.url()).hostname,
              domain: new URL(page.url()).hostname,
              state: st,
            });
          }
          await report("Сессия браузера сохранена (зашифровано)");
          continue;
        }
        override = command;
      }

      if (!pending.length && !override) break;
      const isUserAction = Boolean(override);
      let { action, selector, value } = override || pending.shift();

      if (!isUserAction) step++;
      else if (flow.interactive) step++;

      check();
      if (action === "point") {
        const [x, y] = String(value || "0,0").split(",").map(Number);
        await page.mouse.click(x, y);
        await page.waitForTimeout(250);
      } else if (action === "type") {
        await page.keyboard.type(String(value || ""), { delay: 12 });
      } else if (action === "key") {
        await page.keyboard.press(String(value || "Enter"));
        await page.waitForTimeout(200);
      } else if (action === "goto") {
        if (!allowed(value)) throw Error("url");
        await page.goto(value, { waitUntil: "domcontentloaded" });
      } else if (action === "click" || action === "fill" || action === "select") {
        const item = target(selector);
        await item.waitFor({ state: "visible" });
        if (!isUserAction) {
          const safe = await item.evaluate((el) => {
            if (el.closest("form")?.querySelector("input[type=password]"))
              return false;
            return !el.matches(
              "[type=password],[type=file],[autocomplete=one-time-code],[autocomplete^=cc-]",
            );
          });
          if (!safe) throw Error("input");
        }
        if (action === "click") await item.click();
        else if (action === "select") await item.selectOption(value);
        else await item.fill(value);
      } else if (action === "wait")
        await target(selector).waitFor({ state: "visible" });
      else if (action === "scroll")
        await page.evaluate(
          (d) => window.scrollBy({ top: d, behavior: "instant" }),
          Number(value),
        );
      else if (action === "snapshot") {
        if (images.length < 3) await capture();
      } else if (action === "extract")
        extracts.push(
          (await target(selector).innerText()).trim().slice(0, 6000),
        );
      else if (action === "newtab") await open(value);
      else if (action === "tab") {
        const next = c.pages()[Number(value)];
        if (!next) throw Error("tab");
        page = next;
        await page.bringToFront();
        await startScreencast(page);
        await page.waitForLoadState("domcontentloaded");
      } else if (action === "back")
        await page.goBack({ waitUntil: "domcontentloaded" });
      else throw Error("unknown");
      check();
      await report(
        `${isUserAction ? "Вручную" : step} · ${action} · вкладка ${c.pages().indexOf(page)}`,
      );
    }

    await capture();
    const content = extracts.length
      ? extracts.join("\n\n")
      : await page.locator("body").innerText();
    const savedState = flow.save_session ? await c.storageState().catch(() => null) : null;
    const out = { text: content.slice(0, 18000), log, images, error: "" };
    if (savedState) out.storage_state = savedState;
    return out;
  } catch {
    return {
      text: "",
      log,
      images,
      error: step
        ? `Не выполнен шаг ${step}. Проверьте CSS, доступность страницы и список разрешённых доменов.`
        : "Не удалось открыть страницу. Проверьте доступность сайта и список разрешённых доменов.",
    };
  } finally {
    await stopScreencast();
    await c.close().catch(() => {});
  }
}

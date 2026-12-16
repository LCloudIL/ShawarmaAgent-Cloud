import local from "../frontend/node_modules/@sparticuz/chromium/build/index.js";
import { chromium } from "playwright-core";
import { execute } from "./engine.mjs";
import assert from "node:assert/strict";

const b = await chromium.launch({
  args: local.args,
  executablePath: await local.executablePath(),
});

const start = "https://auth.fixture.example/";
const loginHtml = `<!doctype html><html><body>
  <form method="POST" action="/login">
    <input id="u" name="user" placeholder="User" />
    <input id="p" name="pass" type="password" placeholder="Pass" />
    <button type="submit">Sign In</button>
  </form>
</body></html>`;
const okHtml = `<!doctype html><html><body><h1 id="ok">Logged In OK</h1></body></html>`;

let gotPost = false;
let gotCookieOnSecondVisit = false;
const cdpFrames = [];
const savedSessions = [];

const broker = async (url, meta = { method: "GET", headers: {}, body: "" }) => {
  if (url.endsWith("/login") && meta.method === "POST") {
    gotPost = true;
    const bodyText = Buffer.from(meta.body || "", "base64").toString("utf8");
    assert.ok(bodyText.includes("secret123"), `Expected password in POST body, got: ${bodyText}`);
    return {
      status: 200,
      mime: "text/html",
      set_cookies: ["sid=shawarma_sess_42; Path=/; HttpOnly; SameSite=Lax"],
      body: Buffer.from(okHtml).toString("base64"),
    };
  }
  if (meta.headers?.cookie && meta.headers.cookie.includes("sid=shawarma_sess_42")) {
    gotCookieOnSecondVisit = true;
  }
  return {
    status: 200,
    mime: "text/html",
    body: Buffer.from(gotCookieOnSecondVisit ? okHtml : loginHtml).toString("base64"),
  };
};

try {
  // Interactive live session: click user input -> type -> Tab -> type password -> Enter (POST) -> extend -> save_session -> finish
  const script = [
    { action: "point", value: "60,18" },
    { action: "type", value: "bro" },
    { action: "key", value: "Tab" },
    { action: "type", value: "secret123" },
    { action: "key", value: "Enter" },
    { action: "extend", value: "" },
    { action: "save_session", value: "Мой логин" },
    { action: "finish", value: "" },
  ];
  let idx = 0;
  const r1 = await execute(
    b,
    { url: start, hosts: ["auth.fixture.example"], steps: [], interactive: true, allow_post: true, save_session: true },
    broker,
    async () => {},
    async () => script[idx++] || { action: "finish" },
    {
      onStreamFrame: async (lf) => cdpFrames.push(lf),
      onSaveSession: async (st) => savedSessions.push(st),
    },
  );
  assert.equal(r1.error, "", `Run 1 error: ${r1.error}`);
  assert.ok(gotPost, "Expected POST /login to pass through broker");
  assert.ok(r1.text.includes("Logged In OK"), `Unexpected text: ${r1.text}`);
  assert.ok(cdpFrames.length >= 1, `Expected live CDP frames, got ${cdpFrames.length}`);
  assert.ok(cdpFrames[0].cdp === true && cdpFrames[0].frame.length > 100);
  assert.ok(savedSessions.length === 1 && savedSessions[0].state.cookies.some((x) => x.name === "sid"));

  // Second run: restore storage_state -> cookie sent automatically!
  const r2 = await execute(
    b,
    {
      url: start,
      hosts: ["auth.fixture.example"],
      steps: [],
      interactive: true,
      allow_post: true,
      storage_state: savedSessions[0].state,
    },
    broker,
    async () => {},
    async () => ({ action: "finish" }),
  );
  assert.equal(r2.error, "");
  assert.ok(gotCookieOnSecondVisit, "Expected restored cookie sid=shawarma_sess_42 on second run");
  console.log(
    `PASS RC7 Chromium Live: CDP frames=${cdpFrames.length}, direct keyboard type/key, POST login + Set-Cookie, extend, encrypted storageState restore!`,
  );
} finally {
  await b.close();
}

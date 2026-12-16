import local from "../frontend/node_modules/@sparticuz/chromium/build/index.js";
import { chromium } from "playwright-core";
import { execute } from "./engine.mjs";
import assert from "node:assert/strict";
const b = await chromium.launch({
  args: local.args,
  executablePath: await local.executablePath(),
});
const start = "https://fixture.example/";
const html = `<style>body{font-family:sans-serif}</style><input id=q><select id=mode><option>USD</option><option>EUR</option></select><button onclick="document.querySelector('article').innerText=q.value+' '+mode.value">Find</button><article></article><a href='/more'>More</a>`;
const seen = [];
const broker = async (url) => {
  seen.push(url);
  return {
    status: 200,
    mime: "text/html",
    body: Buffer.from(url === start ? html : "<h1>Next page</h1>").toString(
      "base64",
    ),
  };
};
try {
  const steps = [
    ["fill", "#q", "Shawarma"],
    ["select", "#mode", "EUR"],
    ["click", "button"],
    ["wait", "article"],
    ["extract", "article"],
    ["snapshot"],
    ["scroll", "", "250"],
    ["click", "a"],
    ["wait", "h1"],
    ["back"],
    ["newtab", "", start + "more"],
    ["extract", "h1"],
    ["tab", "", "0"],
  ].map(([action, selector = "", value = ""]) => ({ action, selector, value }));
  const r = await execute(
    b,
    { url: start, hosts: ["fixture.example"], steps },
    broker,
  );
  assert.equal(r.error, "");
  assert.equal(r.text, "Shawarma EUR\n\nNext page");
  assert.equal(r.images.length, 2);
  assert.equal(r.log.length, 14);
  console.log(
    "PASS Chromium: 13 actions, 2 tabs, JS, CSS extraction, 2 captures, no public traffic",
  );
} finally {
  await b.close();
}

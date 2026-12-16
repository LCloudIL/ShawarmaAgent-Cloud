import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = await mkdtemp(join(tmpdir(), "demo-pwa-"));
let ctx;
async function visit() {
  ctx = await pw.launchPersistentContext(dir, {
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  const p = ctx.pages()[0] || (await ctx.newPage());
  p.setDefaultTimeout(12000);
  await p.goto("https://" + process.env.DOMAIN);
  return p;
}
try {
  let p = await visit();
  await p.locator("input[name=code]").waitFor();
  if (process.env.SCREEN_DIR)
    await p.screenshot({
      path: process.env.SCREEN_DIR + "/login.png",
      timeout: 18000,
    });
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await p.locator("input[name=remember]").check();
  await p.getByText("Sign in", { exact: true }).click();
  await p.getByLabel("Configure chat", { exact: true }).waitFor();
  await ctx.close();
  p = await visit();
  await p.getByLabel("Configure chat", { exact: true }).waitFor();
  await p.getByLabel("Menu", { exact: true }).click();
  await p.getByLabel("Sign out", { exact: true }).click();
  await p.locator("input[name=code]").waitFor();
  await ctx.close();
  p = await visit();
  await p.locator("input[name=code]").waitFor();
  console.log(
    "PASS: persistent 390px Chromium profile survives shutdown and logout stays effective after restart",
  );
} finally {
  await ctx?.close();
  await rm(dir, { recursive: true, force: true });
}

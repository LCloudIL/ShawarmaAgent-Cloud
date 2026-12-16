import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import { writeFile, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const b = await pw.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
});
const p = await b.newPage({
  ignoreHTTPSErrors: true,
  viewport: { width: 1240, height: 900 },
});
const errors = [];
p.setDefaultTimeout(49000);
p.on("pageerror", (e) => errors.push(e.message));
p.on("dialog", (d) => d.accept());
const btn = (name) => p.getByRole("button", { name, exact: true }),
  label = (name) => p.getByLabel(name, { exact: true });
const click = (name) => btn(name).click();
const top = async () => {
  await click("Back");
};
const go = (name) =>
  p.locator(".stGrid > button").filter({ hasText: name }).first().click();
const shot = async (key) => {
  if (process.env.SCREEN_DIR)
    await p.screenshot({
      clip: await p.locator(".studio[open]").boundingBox(),
      path: process.env.SCREEN_DIR + "/" + key + ".png",
    });
};
try {
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await click("Sign in");
  await click("Configure chat");
  await go("Chat profile");
  await p.locator("[name=title]").fill("Financial report");
  await click("Create chat");
  await p.locator(".studio[open]").waitFor({ state: "hidden" });
  await click("Configure chat");
  const ms = (name) => p.getByTestId("mission-" + name);
  await go("Missions");
  await ms("goal").fill(
    "Check two payments: 400 UAH and 425 UAH. Prepare a note in Markdown.",
  );
  await ms("consent").check();
  await ms("launch").click();
  await p.locator('.msnView[data-status="review"]').waitFor();
  assert.equal(await ms("step").count(), 2);
  await ms("step").first().fill("Add the amounts and check the currency");
  await shot("mission-review");
  await ms("approve").click();
  const a = ms("output").locator("a");
  await a.waitFor();
  const data = await p.request.get(
    new URL(await a.getAttribute("href"), p.url()).href,
  );
  assert.ok((await data.text()).includes("825 UAH"));
  await shot("mission-done");
  console.log(
    "PASS: mission plan -> owner edits -> two worker steps -> saved Markdown",
  );
  await top();
  await go("Sub-agents");
  await p
    .locator(".swarm form textarea")
    .first()
    .fill("Check the total of 825 UAH for payments of 400 and 425.");
  const boxes = p.locator(".swarm fieldset input[type=checkbox]");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await p.locator(".swarm form button.primary").click();
  await p.locator(".sw-card .sw-done").nth(1).waitFor();
  await p
    .locator(".sw-card button")
    .filter({ hasText: "Build synthesis" })
    .click();
  await p.locator(".sw-card .sw-done").nth(2).waitFor();
  console.log("PASS: two independent responses -> owner requests synthesis");
  await shot("swarm");
  assert.deepEqual(errors, []);
} catch (e) {
  console.error(
    (
      await p
        .locator(".studio[open]")
        .innerText({ timeout: 1200 })
        .catch(() => "")
    ).slice(-800),
  );
  throw e;
} finally {
  await b.close();
}

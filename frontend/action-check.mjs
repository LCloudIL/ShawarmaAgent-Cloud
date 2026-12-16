import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import assert from "node:assert/strict";

const origin = "https://" + process.env.DOMAIN;
const b = await pw.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
});
const p = await b.newPage({
  ignoreHTTPSErrors: true,
  serviceWorkers: "block",
  viewport: { width: 1240, height: 900 },
});
const errors = [];
p.setDefaultTimeout(49000);
p.on("pageerror", (e) => errors.push(e.message));
p.on("dialog", (d) => d.accept());
const click = (name) => p.getByRole("button", { name, exact: true }).click();
const go = (name) =>
  p.locator(".stGrid > button").filter({ hasText: name }).first().click();
const ms = (name) => p.getByTestId("mission-" + name);
const review = p.locator('.msnView[data-status="tool_review"]');
async function allow(tool) {
  const consent = ms("action-consent");
  await consent.waitFor();
  assert.equal(await consent.isChecked(), false);
  assert.equal(await ms("allow").isDisabled(), true);
  if (tool === "browser") {
    assert.equal(await ms("guide").isChecked(), false);
    await ms("guide").check();
  }
  await consent.check();
  if (process.env.SCREEN_DIR) {
    await ms("allow").scrollIntoViewIfNeeded();
    await p.screenshot({
      clip: await p.locator(".studio[open]").boundingBox(),
      timeout: 70000,
      path: `${process.env.SCREEN_DIR}/mission-${tool}-review.png`,
    });
  }
  await ms("allow").click();
}

try {
  await p.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await p.goto(origin);
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await click("Войти");
  const goal =
    "Открой https://fixture.example/, обнови цену, рассчитай стоимость двух штук и составь отчёт в Markdown.";
  await p.getByLabel("Задание", { exact: true }).fill(goal);
  await click("Открыть как миссию");
  assert.equal(await ms("goal").inputValue(), goal);
  for (const tool of ["linux", "browser"]) {
    assert.equal(await ms(tool).isChecked(), false);
    await ms(tool).check();
  }
  await ms("consent").check();
  await ms("launch").click();
  await p.locator('.msnView[data-status="review"]').waitFor();
  assert.equal(await ms("step").count(), 3);
  await ms("approve").click();

  await review.waitFor();
  await review.getByText("https://fixture.example/", { exact: true }).waitFor();
  await allow("browser");
  await ms("watch").click();
  await p.locator(".watch img.ww-touch").waitFor();
  await click("Вернуть агенту");
  await p.locator('.watch img[alt="Снимок запуска"]').waitFor();
  await click("Закрыть просмотр");
  await review.locator("pre").filter({ hasText: "awk " }).waitFor();
  await review.getByText("step1.txt", { exact: true }).waitFor();
  await allow("linux");

  const link = ms("output").locator("a");
  await link.waitFor();
  const url = new URL(await link.getAttribute("href"), p.url());
  assert.equal(url.origin, origin);
  const file = await p.request.get(url.href, { maxRedirects: 0 });
  assert.ok(file.ok());
  assert.equal(
    (await file.text()).trim(),
    "# Отчёт\n\nЦена за штуку: 42. За две штуки: **84**.",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: approved plan -> browser consent -> Chromium click/extract -> Linux consent -> manual pause/resume + fixed awk via mock IPC -> Markdown download",
  );
} catch (e) {
  console.error(
    (
      await p
        .locator(".studio[open]")
        .innerText({ timeout: 1200 })
        .catch(() => "")
    ).slice(-1200),
  );
  throw e;
} finally {
  await b.close();
}

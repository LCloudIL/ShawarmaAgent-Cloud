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
p.setDefaultTimeout(50000);
p.on("pageerror", (e) => errors.push(e.message));
p.on("dialog", (d) => d.accept());
const btn = (name) => p.getByRole("button", { name, exact: true }),
  label = (name) => p.getByLabel(name, { exact: true });
const click = (name) => btn(name).click();
const top = async () => {
  await click("Назад");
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
  await p.route("**/*", (r) =>
    new URL(r.request().url()).host === process.env.DOMAIN
      ? r.continue()
      : r.abort(),
  );
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await click("Войти");
  await click("Настроить чат");
  await go("Профиль чата");
  await p.locator("[name=title]").fill("Тестовый чат Muse");
  await click("Создать чат");
  await p.locator(".studio[open]").waitFor({ state: "hidden" });
  await click("Настроить чат");
  await go("Модели и расходы");
  await p.getByTestId("muse-profile").click();
  const models = p.getByTestId("muse-model");
  await models.selectOption("muse-wonder-1.0");
  assert.equal(await models.locator("option").count(), 3);
  await click("Сохранить и выбрать");
  await p.locator(".model-picker [role=status]").waitFor();
  await click("Закрыть студию");
  await label("Задание").fill("Контрольный вопрос");
  await click("Отправить");
  await p
    .locator(".history")
    .getByText("Ответ тестового профиля Muse", { exact: true })
    .waitFor();
  await p.getByTestId("sidebar-settings").click();
  await p.getByTestId("settings-providers").click();
  await p.getByText(/Последний · muse-wonder-1.0/).waitFor();
  await shot("muse-models");
  await p.getByTestId("studio-back-btn").click();
  await p.getByTestId("settings-providers").waitFor();
  await p.locator(".ios-navbar-back").click();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: Muse (Meta Model API) profile -> one mock Meta request via worker -> chat reply and ledger",
  );
} catch (e) {
  console.error(
    (
      await p
        .locator(".studio[open]")
        .innerText({ timeout: 1400 })
        .catch(() => "")
    ).slice(-650),
  );
  throw e;
} finally {
  await b.close();
}

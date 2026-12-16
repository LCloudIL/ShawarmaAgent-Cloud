import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
const b = await pw.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
});
const errors = [];
try {
  const p = await b.newPage({ ignoreHTTPSErrors: true });
  p.setDefaultTimeout(16000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.status() !== 401)
      errors.push(r.status() + " " + new URL(r.url()).pathname);
  });
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[type=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await p.locator("input[name=remember]").check();
  await p.getByText("Войти", { exact: true }).click();
  await p.getByLabel("Настроить чат", { exact: true }).waitFor();
  await p.reload();
  await p.getByLabel("Настроить чат", { exact: true }).waitFor();
  console.log("Remembered after refresh");
  await p
    .locator("input[type=file]")
    .first()
    .setInputFiles("public/icon-192.png");
  await p.getByAltText("Вложение").waitFor();
  await p.getByLabel("Задание", { exact: true }).fill("Проверить расписание");
  await p.getByLabel("Отправить", { exact: true }).click();
  await p.getByText("В очереди", { exact: true }).waitFor();
  await p.waitForFunction(
    () => document.querySelector('img[alt="Фото к заданию"]')?.naturalWidth > 0,
  );
  await p.getByText("Отменить", { exact: true }).click();
  await p.getByText("Отменено", { exact: true }).waitFor();
  for (const width of [1320, 390]) {
    await p.setViewportSize({ width, height: 820 });
    await p.waitForTimeout(300);
    await p.getByLabel("Настроить чат", { exact: true }).click();
    if (process.env.SCREEN_DIR)
      await p.screenshot({
        timeout: 25000,
        animations: "disabled",
        path: process.env.SCREEN_DIR + "/studio-" + width + ".png",
      });
    const count = await p.locator(".stGrid>button").count();
    if (count < 15) throw Error(`Expected grouped tools >= 15, got ${count}`);
    for (let i = 0; i < count; i++) {
      const tab = p.locator(".stGrid>button").nth(i);
      const label = (await tab.innerText()).split("\n")[0];
      await tab.click();
      await p.locator("dialog[open] .stBody > *").first().waitFor();
      await p.locator("dialog[open] .stBody").evaluate((el) => (el.scrollTop = 0));
      const overflow = await p
        .locator("dialog[open] .stBody")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      if (overflow > 3) errors.push(`${label} ${width} overflow ${overflow}`);
      console.log(width, label);
      await p.getByLabel("Назад", { exact: true }).first().click();
    }
    await p.getByLabel("Закрыть студию").click();
  }
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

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
  const pass = crypto.randomUUID();
  await p.getByLabel("Настроить чат", { exact: true }).click();
  await p.locator(".stGrid>button").nth(11).click();
  const panel = p.locator(".z-transfer");
  await panel.locator("input[type=password]").first().fill(pass);
  await panel.locator("input[type=password]").last().fill(pass);
  const download = p.waitForEvent("download");
  await panel.getByText("Скачать зашифрованный архив").click();
  const file = await download;
  await panel.getByText("Перенести", { exact: true }).click();
  await panel.locator("input[type=file]").setInputFiles(await file.path());
  await panel.locator("input[type=password]").fill(pass);
  await panel.getByText("Проверить архив").click();
  await panel.getByText("Содержимое архива").waitFor();
  await panel.getByText("Добавить новые записи").click();
  await panel.getByText(/Перенос завершён/).waitFor();
  console.log(
    "Browser: exported encrypted archive, previewed and imported confirmed copy",
  );
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

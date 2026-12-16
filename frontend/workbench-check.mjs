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
p.setDefaultTimeout(22000);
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
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await click("Войти");
  await click("Настроить чат");
  await go("Профиль чата");
  await p.locator("[name=title]").fill("Обработка документов");
  await click("Создать чат");
  await p.locator(".studio[open]").waitFor({ state: "hidden" });
  await click("Настроить чат");
  await go("Распознавание");
  await label("Выбрать скан или фото").setInputFiles(
    process.env.FIXTURE_DIR + "/scan.png",
  );
  await click("Распознать текст");
  const preview = p.locator(".ocr textarea");
  await preview.waitFor();
  const body = await preview.inputValue();
  assert.ok(
    body.includes("425") && body.includes("Україно") && body.includes("Москва"),
  );
  await p.locator(".ocr-thumb").waitFor();
  await shot("ocr");
  await click("Сохранить TXT в чате");
  await p.locator(".ocr [role=status]").waitFor();
  console.log("PASS: real three-language OCR in Chromium, saved as TXT");
  await top();
  await go("Папки, версии");
  await p.locator(".dvRow .dvGrow").first().click();
  await click("В лабораторию");
  await p.getByLabel("Имя с расширением").fill("scan.txt");
  await click("Копировать");
  await p.getByText("Копия создана в лаборатории.").waitFor();
  await top();
  await go("Лаборатория");
  await click("Терминал");
  await label("Передать scan.txt").check();
  await label("Команда /bin/sh").fill("wc -w < scan.txt > count.txt");
  await p.getByPlaceholder("n.txt, итог.csv").fill("count.txt");
  await label("Сохранить count.txt").check();
  await click("Выполнить");
  await p.locator(".lab-sync.saved").waitFor();
  await label("Передать count.txt").waitFor();
  await shot("terminal");
  console.log(
    "PASS: Drive to Linux workspace, mocked runner + real queue, saved output",
  );
  await top();
  await go("Папки, версии");
  await click("Из лаборатории");
  await p.getByLabel("Сохранённый файл лаборатории").selectOption("count.txt");
  await click("Копировать");
  await p.getByText("Копия из лаборатории создана.").waitFor();
  await click("Папка");
  await p.getByLabel("Название папки").fill("Новые счета");
  await click("Создать");
  await p.getByText("Папка создана.").waitFor();
  await p
    .locator(".dvUpload input")
    .setInputFiles(process.env.FIXTURE_DIR + "/report.pdf");
  await p.locator(".dvRow .dvGrow").filter({ hasText: "report.pdf" }).click();
  await click("Имя и папка");
  await p
    .locator(".drive select")
    .last()
    .selectOption({ label: "Новые счета" });
  await click("Применить");
  await p.getByText("Изменения сохранены.").waitFor();
  await label("Папка").selectOption("all");
  await shot("drive");
  await top();
  await go("Автопилот");
  await p.getByLabel("Откуда брать документы").selectOption({ index: 1 });
  await click("Включить правило");
  await p.locator(".inbRow").first().waitFor();
  await click("Закрыть студию");
  await p.goto("about:blank");
  console.log("Client has left the PWA; worker continues with PDF.");
  await writeFile(process.env.FIXTURE_DIR + "/away", "yes");
  const done = process.env.FIXTURE_DIR + "/server-done";
  for (let k = 0; k < 100; k++) {
    if (await readFile(done, "utf8").catch(() => "")) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  assert.equal(await readFile(done, "utf8"), "done");
  await p.goto("https://" + process.env.DOMAIN);
  await p
    .locator("nav button")
    .filter({ hasText: "Обработка документов" })
    .first()
    .click();
  await click("Настроить чат");
  await go("Автопилот");
  const output = p.locator(".inbRow button").filter({ hasText: "Итог-" });
  await output.waitFor({ timeout: 47000 });
  await shot("inbox");
  await output.first().click();
  await p.locator(".dvRow .dvGrow").filter({ hasText: "Итог-" }).click();
  const result = await label("Текст документа").inputValue();
  assert.ok(result.includes("425") && result.includes("Україно"));
  console.log(
    "PASS: real PDF -> Celery Beat + worker -> OCR -> new TXT, zero AI calls",
  );
  await top();
  await go("Состояние сервера");
  await p.locator(".mo-core").waitFor();
  await shot("monitor");
  assert.deepEqual(errors, []);
} catch (e) {
  console.error(
    (
      await p
        .locator(".studio[open]")
        .innerText({ timeout: 1200 })
        .catch(() => "")
    ).slice(-900),
  );
  throw e;
} finally {
  await b.close();
}

import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
const b = await pw.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
});
const errors = [];
try {
  const p = await b.newPage({ ignoreHTTPSErrors: true });
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.status() !== 401)
      errors.push(r.status() + " " + new URL(r.url()).pathname);
  });
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[type=password]").fill(process.env.APP_PASSWORD);
  await p.locator('input[name=code]').fill(process.env.TEST_OTP);await p.locator('input[name=remember]').check();
  await p.getByText("Войти", { exact: true }).click();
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
  for(const width of [1320,390]){
    await p.setViewportSize({width,height:820});
    const draft=p.getByLabel('Задание',{exact:true});await draft.fill('Мой вопрос');
    let sent=false;p.on('request',r=>{if(r.method()==='POST')sent=true});
    await p.getByLabel('Настроить чат',{exact:true}).click();await p.locator('.stGrid>button').nth(7).click();
    const click=t=>p.locator('.bt').getByText(t,{exact:true}).click();
    await click('Вставка');await p.getByLabel('Исходный текст').fill('<article><h2>Тест</h2><p>Выбрано 42</p></article><p>Пропустить</p>');await p.getByLabel('Разобрать как HTML').check();await click('Разобрать');await click('CSS');await p.getByLabel('CSS-селектор').fill('article p');await click('Извлечь');await p.locator('.bt-results input').check();await click('В черновик');
    const x=await draft.inputValue();if(!x.includes('Мой вопрос')||!x.includes('Выбрано 42')||!x.includes('Недоверенные данные')||x.includes('Пропустить')||sent)throw Error('draft mismatch');console.log(width,'HTML -> CSS -> draft OK');
  }
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

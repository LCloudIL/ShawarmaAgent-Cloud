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
  await p.getByText("Sign in", { exact: true }).click();
  await p
    .locator("input[type=file]")
    .first()
    .setInputFiles("public/icon-192.png");
  await p.getByAltText("Attachment").waitFor();
  await p.getByLabel("Task", { exact: true }).fill("Check the schedule");
  await p.getByLabel("Send", { exact: true }).click();
  await p.getByText("Queued", { exact: true }).waitFor();
  await p.waitForFunction(
    () => document.querySelector('img[alt="Photo for the task"]')?.naturalWidth > 0,
  );
  await p.getByText("Cancel", { exact: true }).click();
  await p.getByText("Cancelled", { exact: true }).waitFor();
  const show=async()=>{await p.getByLabel('Configure chat',{exact:true}).click();await p.locator('.stGrid>button').nth(1).click();await p.locator('.lib[aria-busy=false]').waitFor()};
  await show();await p.locator('.lib').getByText('Add',{exact:true}).click();await p.locator('.lib form input[maxlength="120"]').fill('Price format');await p.locator('.lib form textarea').fill('Prices in hryvnias');await p.locator('.lib form select').selectOption('chat');await p.locator('.lib form button[type=submit]').click();await p.locator('.lib-open').first().waitFor();
  await p.getByLabel('Close Studio').click();await p.getByText('New chat',{exact:true}).first().click();await p.getByLabel('Task',{exact:true}).fill('Another project');await p.getByLabel('Send',{exact:true}).click();await p.getByText('Queued',{exact:true}).waitFor();await show();if(await p.locator('.lib-open').count())throw Error('Unexpected entry');await p.getByLabel('Close Studio').click();await p.locator('nav button').filter({hasText:'Check the schedule'}).first().click();await show();if(!((await p.locator('.lib-open').first().innerText()).includes('Price format')))throw Error('Missing entry');console.log('Scoped memory persisted and isolated');
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

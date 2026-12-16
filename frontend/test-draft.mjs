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
  await p.getByText("Sign in", { exact: true }).click();
  await p.getByLabel("Configure chat", { exact: true }).waitFor();
  await p.reload();
  await p.getByLabel("Configure chat", { exact: true }).waitFor();
  console.log("Remembered after refresh");
  await p
    .locator("input[type=file]")
    .first()
    .setInputFiles("public/icon-192.png");
  await p.getByAltText("Attachment").waitFor();
  await p.getByLabel("Task", { exact: true }).fill("Check the schedule");
  await p.getByLabel("Send", { exact: true }).click();
  await p.getByText("Queued", { exact: true }).waitFor();
  await p.waitForFunction(
    () => document.querySelector('img[alt="Task photo"]')?.naturalWidth > 0,
  );
  await p.getByText("Cancel", { exact: true }).click();
  await p.getByText("Cancelled", { exact: true }).waitFor();
  const draft=p.getByLabel('Task',{exact:true});await draft.fill('Show the price');
  await p.getByLabel('Configure chat',{exact:true}).click();await p.locator('.stGrid>button').nth(9).click();
  const panel=p.locator('.pilot form');await panel.locator('fieldset input').first().fill('Price test');await panel.locator('fieldset input').nth(1).fill('https://fixture.example/');await panel.getByText('Add step').click();await panel.locator('.pl-step select').selectOption('extract');await panel.locator('.pl-step input').fill('h1');
  const saved=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/pilot');await panel.getByText('Save',{exact:true}).click();const {id}=await (await saved).json();if(!id)throw Error('No scenario saved');
  let posts=0;p.on('request',r=>{if(r.method()==='POST')posts++});await panel.getByText('To draft',{exact:true}).click();await draft.waitFor();if((await draft.inputValue())!=='/browse '+id+' Show the price'||posts)throw Error('Draft not preserved');
  await p.getByLabel('Configure chat',{exact:true}).click();await p.locator('.stGrid>button').nth(9).click();await panel.locator('input').first().waitFor();await p.locator('.pilot .pl-list button').filter({hasText:'Price test'}).click();if((await panel.locator('.pl-step input').inputValue())!=='h1'||posts)throw Error('Bad persisted step');console.log('PASS: saved scenario, draft only, no execution, restored CSS step');
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

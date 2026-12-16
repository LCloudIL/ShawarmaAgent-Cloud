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
  const openLab=async()=>{await p.getByLabel('Configure chat',{exact:true}).click();await p.locator('.stGrid>button').nth(10).click();await p.locator('.lab-note').waitFor();await p.getByLabel('File name',{exact:true}).waitFor()};
  const close=()=>p.getByLabel('Close studio',{exact:true}).click();
  const txt=p.getByLabel('Text or code',{exact:true});const file=p.locator('.lab-name').filter({hasText:'note.txt'});
  await openLab();await p.getByLabel('File name',{exact:true}).fill('note.txt');await txt.fill('Save test');await p.locator('.lab').getByText('Save',{exact:true}).click();await file.waitFor();await close();
  await p.locator('aside').getByText('New chat',{exact:true}).click();await p.getByLabel('Task',{exact:true}).fill('Second project');await p.getByLabel('Send',{exact:true}).click();await p.getByText('Queued',{exact:true}).waitFor();await openLab();if(await file.count())throw Error('Unexpected file');await close();
  await p.locator('nav button').filter({hasText:'Check the schedule'}).first().click();await openLab();await file.click();if(await txt.inputValue()!=='Save test')throw Error('Content mismatch');console.log('PASS: Lab file stored, hidden in second chat, loaded intact in first');
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

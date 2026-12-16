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
    () => document.querySelector('img[alt="Task photo"]')?.naturalWidth > 0,
  );
  await p.getByText("Cancel", { exact: true }).click();
  await p.getByText("Cancelled", { exact: true }).waitFor();
  for(const width of [1320,390]){
    await p.setViewportSize({width,height:820});
    const draft=p.getByLabel('Task',{exact:true});await draft.fill('My question');
    let sent=false;p.on('request',r=>{if(r.method()==='POST')sent=true});
    await p.getByLabel('Configure chat',{exact:true}).click();await p.locator('.stGrid>button').nth(7).click();
    const click=t=>p.locator('.bt').getByText(t,{exact:true}).click();
    await click('Paste');await p.getByLabel('Source text').fill('<article><h2>Test</h2><p>Selected 42</p></article><p>Skip</p>');await p.getByLabel('Parse as HTML').check();await click('Parse');await click('CSS');await p.getByLabel('CSS selector').fill('article p');await click('Extract');await p.locator('.bt-results input').check();await click('To draft');
    const x=await draft.inputValue();if(!x.includes('My question')||!x.includes('Selected 42')||!x.includes('Untrusted data')||x.includes('Skip')||sent)throw Error('draft mismatch');console.log(width,'HTML -> CSS -> draft OK');
  }
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

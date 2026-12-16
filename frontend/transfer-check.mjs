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
  const pass = crypto.randomUUID();
  await p.getByLabel("Configure chat", { exact: true }).click();
  await p.locator(".stGrid>button").nth(11).click();
  const panel = p.locator(".z-transfer");
  await panel.locator("input[type=password]").first().fill(pass);
  await panel.locator("input[type=password]").last().fill(pass);
  const download = p.waitForEvent("download");
  await panel.getByText("Download the encrypted archive").click();
  const file = await download;
  await panel.getByText("Transfer", { exact: true }).click();
  await panel.locator("input[type=file]").setInputFiles(await file.path());
  await panel.locator("input[type=password]").fill(pass);
  await panel.getByText("Check the archive").click();
  await panel.getByText("Archive contents").waitFor();
  await panel.getByText("Add new records").click();
  await panel.getByText(/Transfer complet/).waitFor();
  console.log(
    "Browser: exported encrypted archive, previewed and imported confirmed copy",
  );
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log("Browser OK");
} finally {
  await b.close();
}

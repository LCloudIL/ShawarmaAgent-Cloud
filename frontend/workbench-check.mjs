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
  await click("Back");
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
  await click("Sign in");
  await click("Configure chat");
  await go("Chat profile");
  await p.locator("[name=title]").fill("Document processing");
  await click("Create chat");
  await p.locator(".studio[open]").waitFor({ state: "hidden" });
  await click("Configure chat");
  await go("Recognition");
  await label("Choose a scan or photo").setInputFiles(
    process.env.FIXTURE_DIR + "/scan.png",
  );
  await click("Recognize text");
  const preview = p.locator(".ocr textarea");
  await preview.waitFor();
  const body = await preview.inputValue();
  assert.ok(
    body.includes("425") && body.includes("\u0423\u043a\u0440\u0430\u0457\u043d\u043e") && body.includes("\u041c\u043e\u0441\u043a\u0432\u0430"),
  );
  await p.locator(".ocr-thumb").waitFor();
  await shot("ocr");
  await click("Save TXT in chat");
  await p.locator(".ocr [role=status]").waitFor();
  console.log("PASS: real three-language OCR in Chromium, saved as TXT");
  await top();
  await go("Folders, versions");
  await p.locator(".dvRow .dvGrow").first().click();
  await click("To lab");
  await p.getByLabel("Name with extension").fill("scan.txt");
  await click("Copy");
  await p.getByText("Copy created in the lab.").waitFor();
  await top();
  await go("Lab");
  await click("Terminal");
  await label("Pass scan.txt").check();
  await label("Command /bin/sh").fill("wc -w < scan.txt > count.txt");
  await p.getByPlaceholder("n.txt, result.csv").fill("count.txt");
  await label("Save count.txt").check();
  await click("Run");
  await p.locator(".lab-sync.saved").waitFor();
  await label("Pass count.txt").waitFor();
  await shot("terminal");
  console.log(
    "PASS: Drive to Linux workspace, mocked runner + real queue, saved output",
  );
  await top();
  await go("Folders, versions");
  await click("From lab");
  await p.getByLabel("Saved lab file").selectOption("count.txt");
  await click("Copy");
  await p.getByText("Copy from the lab created.").waitFor();
  await click("Folder");
  await p.getByLabel("Folder name").fill("New invoices");
  await click("Create");
  await p.getByText("Folder created.").waitFor();
  await p
    .locator(".dvUpload input")
    .setInputFiles(process.env.FIXTURE_DIR + "/report.pdf");
  await p.locator(".dvRow .dvGrow").filter({ hasText: "report.pdf" }).click();
  await click("Name and folder");
  await p
    .locator(".drive select")
    .last()
    .selectOption({ label: "New invoices" });
  await click("Apply");
  await p.getByText("Changes saved.").waitFor();
  await label("Folder").selectOption("all");
  await shot("drive");
  await top();
  await go("Autopilot");
  await p.getByLabel("Document source").selectOption({ index: 1 });
  await click("Enable rule");
  await p.locator(".inbRow").first().waitFor();
  await click("Close Studio");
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
    .filter({ hasText: "Document processing" })
    .first()
    .click();
  await click("Configure chat");
  await go("Autopilot");
  const output = p.locator(".inbRow button").filter({ hasText: "Result-" });
  await output.waitFor({ timeout: 47000 });
  await shot("inbox");
  await output.first().click();
  await p.locator(".dvRow .dvGrow").filter({ hasText: "Result-" }).click();
  const result = await label("Document text").inputValue();
  assert.ok(result.includes("425") && result.includes("\u0423\u043a\u0440\u0430\u0457\u043d\u043e"));
  console.log(
    "PASS: real PDF -> Celery Beat + worker -> OCR -> new TXT, zero AI calls",
  );
  await top();
  await go("Server status");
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

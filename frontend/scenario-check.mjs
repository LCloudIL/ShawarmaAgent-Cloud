import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright";
import assert from "node:assert/strict";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const b = await pw.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
});
const tmp = await mkdtemp(join(tmpdir(), "export4-"));
try {
  const p = await b.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 890 },
  });
  p.setDefaultTimeout(18000);
  p.on("pageerror", (e) => console.log("UI error", e.name));
  const text = (s) => p.getByText(s, { exact: true });
  const label = (s) => p.getByLabel(s, { exact: true });
  await p.goto("https://" + process.env.DOMAIN);
  await p.locator("input[name=password]").fill(process.env.APP_PASSWORD);
  await p.locator("input[name=code]").fill(process.env.TEST_OTP);
  await text("Sign in").click();
  await p.locator('button[aria-label="Chat documents"]').click();
  await p.locator(".attach input[type=file]").setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("sample-line"),
  });
  await text("Attach to message").click();
  await label("Task").fill("Prepare a summary");
  await label("Send").click();
  await label("Export reply").click();
  console.log("PASS: document attached and processed");
  const dialog = p.locator(".reply-export");
  for (const [title, ext] of [
    ["Word", "docx"],
    ["Excel", "xlsx"],
    ["CSV", "csv"],
    ["Markdown", "md"],
    ["TXT", "txt"],
  ]) {
    const got = p.waitForEvent("download");
    await dialog.locator("button").filter({ hasText: title }).first().click();
    const d = await got;
    console.log("suggested", d.suggestedFilename());
    assert(
      d.suggestedFilename() === "download" ||
        d.suggestedFilename().endsWith("." + ext),
    );
    await d.saveAs(join(tmp, "report." + ext));
    if (ext === "xlsx") {
      await dialog.getByText("Save to chat files").click();
      await dialog.getByText("Saved to chat files").waitFor();
      console.log("PASS: saved worksheet to chat");
    }
    console.log("Exported", ext);
  }
  await dialog.getByLabel("Close", { exact: true }).click();
  for (const ext of ["docx", "xlsx"]) {
    await p.locator('button[aria-label="Chat documents"]').click();
    await p
      .locator(".attach input[type=file]")
      .setInputFiles(join(tmp, "report." + ext));
    const field = label("Document preview");
    await p.locator(".attach textarea, .attach [role=alert]").first().waitFor();
    if (!(await field.isVisible()))
      throw Error(
        "Roundtrip " +
          ext +
          ": " +
          (await p.locator(".attach [role=alert]").innerText()),
      );
    assert.match(await field.inputValue(), /Coffee/);
    await label("Close documents").click();
    console.log("PASS: export -> reimport", ext);
  }
  await label("Configure chat").click();
  await p.locator(".stGrid>button").nth(9).click();
  const panel = p.locator(".pilot form");
  await panel.locator("fieldset input").first().fill("Price check");
  await panel.locator("fieldset input").nth(1).fill("https://fixture.example/");
  await panel.getByText("Add step").click();
  await panel.locator(".pl-step select").selectOption("extract");
  await panel.locator(".pl-step input").fill("article");
  await panel.getByText("Save", { exact: true }).click();
  await text("With a pause at the start").click();
  await label("Send").click();
  await text("Watch browser").click();
  await text("Return control to the agent").waitFor();
  const frame = p.locator(".watch img.ww-touch");
  await frame.waitFor();
  await frame.evaluate((img) => img.decode());
  if (process.env.SCREEN_DIR) {
    await p
      .screenshot({
        path: process.env.SCREEN_DIR + "/watch.png",
        timeout: 30000,
        animations: "disabled",
      })
      .catch(() => console.log("No screenshot"));
  }
  const bounds = await frame.boundingBox();
  await frame.click({
    position: {
      x: (bounds.width * 140) / 1366,
      y: (bounds.height * 365) / 840,
    },
  });
  await p.getByText(/Manual · click/).waitFor();
  await text("Return control to the agent").click();
  await p.locator('.watch img[alt="Run snapshot"]').waitFor();
  await label("Close viewing").click();
  await p.getByText("Price: 425 UAH", { exact: true }).waitFor();
  console.log(
    "PASS: owner UI -> watch same page -> point click -> resume -> updated price appears in chat",
  );
} finally {
  await b.close();
  await rm(tmp, { recursive: true, force: true });
}

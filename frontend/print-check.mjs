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
  await text("Войти").click();
  await p.locator('button[aria-label="Документы чата"]').click();
  await p.locator(".attach input[type=file]").setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("sample-line"),
  });
  await text("Прикрепить к сообщению").click();
  await label("Задание").fill("Подготовь сводку");
  await label("Отправить").click();
  await label("Экспорт ответа").click();
  console.log("PASS: document attached and processed");
  const dialog = p.locator(".reply-export");
  await p.evaluate(()=>{const insert=document.body.append.bind(document.body);document.body.append=(...nodes)=>{insert(...nodes);for(const node of nodes){if(node instanceof HTMLIFrameElement && node.className==='reply-print-frame') node.contentWindow.print=()=>{window.testPrint=node.contentDocument.documentElement.outerHTML;};}}});
  await dialog.locator('button').filter({hasText:'Печать / PDF'}).click();
  const html=await p.evaluate(()=>window.testPrint);assert.ok(html.includes('Кофе')&&html.includes('425')&&html.includes('<table>')&&!html.includes('Подготовь сводку')&&!html.includes('sample-line'));
  await p.setContent(html);const result=await p.pdf({format:'A4',printBackground:true});assert.equal(result.subarray(0,4).toString(),'%PDF');console.log('PASS: isolated print document, heading and table, no user prompt or attachment, rendered PDF',result.length,'bytes');
}finally {await b.close();await rm(tmp,{recursive:true,force:true})}

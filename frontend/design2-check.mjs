// Synthetic-only UI checks. Service workers blocked, network allowlisted to local assets/API mocks.
import { chromium } from '@playwright/test';
import { checkHeader } from './header-check.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser = await chromium.launch({headless:true});
try {
 const page=await browser.newPage({serviceWorkers:'block'});page.setDefaultTimeout(10000);
 await page.route('**/*',async route=>{const u=new URL(route.request().url());const path=u.pathname==='/'?'/index.html':u.pathname;if(u.hostname!=='local.invalid'||!/^\/(?:index\.html|assets\/[\w.-]+|[\w-]+\.png|manifest\.webmanifest)$/.test(path))return route.abort();return route.fulfill({path:'dist'+path})});
 await page.addInitScript({content:await readFile('design2-demo.js','utf8')});
 for(const width of [320,390,430]){
  await page.setViewportSize({width,height:844});await page.goto('https://local.invalid/');await page.locator('.d2c-entry').first().click();const dims=await checkHeader(page);assert.equal(dims.delta,0);
  await page.getByLabel('Ответить с цитатой').first().click();const input=page.getByLabel('Задание',{exact:true});await input.fill('Draft A');const back=()=>page.locator('.d2c-bar button').first().click();await back();await page.locator('.d2c-entry').nth(1).click();assert.equal(await page.getByTestId('reply-quote-bar').count(),0);await input.fill('Question B');await page.getByLabel('Отправить',{exact:true}).click();await page.waitForFunction(()=>window.demo.requests.length>0);assert.deepEqual(await page.evaluate(()=>window.demo.requests[0]),{chat_id:'c1',pieces:[],prompt:'Question B'});await back();await page.locator('.d2c-entry').first().click();assert.equal(await input.inputValue(),'Draft A');await page.getByTestId('reply-quote-bar').waitFor();
  await page.getByLabel('Ответить с цитатой').first().click();await input.fill('Draft B');await back();await page.locator('.d2c-entry').nth(1).click();await input.fill('Question A');await page.evaluate(()=>window.demo.fail=true);await page.getByLabel('Отправить',{exact:true}).click();await page.getByRole('alert').waitFor();assert.equal(await input.inputValue(),'Question A');await page.evaluate(()=>window.demo.fail=false);await page.getByLabel('Отправить',{exact:true}).click();await page.waitForFunction(()=>window.demo.requests.length===2);assert.equal((await page.evaluate(()=>window.demo.requests[1])).prompt,'Question A');await back();await page.locator('.d2c-entry').first().click();assert.equal(await input.inputValue(),'Draft B');await page.getByTestId('reply-quote-bar').waitFor();
  await page.getByTestId('header-more').click();await page.getByTestId('chat-tools-toggle').click();await page.getByText(/Linux: Авто/).waitFor();await page.keyboard.press('Escape');await page.getByLabel('Добавить').click();await page.getByText('Документы чата',{exact:true}).waitFor();await page.keyboard.press('Escape');
  const models=await page.locator('[data-d2-center]').boundingBox();assert(Math.abs(models.x+models.width/2-width/2)<.5);
  console.log(`PASS width=${width} center=0px quotes drafts network model header`);
 }
}finally{await browser.close()}

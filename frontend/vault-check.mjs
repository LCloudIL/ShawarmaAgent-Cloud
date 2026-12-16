import assert from "node:assert/strict";
import chromium from "@sparticuz/chromium";
import { chromium as pw } from "playwright-core";

const base = "https://" + process.env.DOMAIN;
const b = await pw.launch({
  executablePath: await chromium.executablePath(),
  args: chromium.args,
});
const context = await b.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1366, height: 840 },
});
const p = await context.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
p.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});

try {
  await p.route("**/*", (r) =>
    new URL(r.request().url()).host === process.env.DOMAIN
      ? r.continue()
      : r.abort(),
  );

  // 1. Login with ZERO AI keys in .env
  await p.goto(base, { waitUntil: "domcontentloaded" });
  await p.getByLabel("Пароль").fill(process.env.APP_PASSWORD);
  await p.getByLabel("Google Authenticator").fill(process.env.TEST_OTP);
  await p.getByRole("button", { name: "Войти" }).click();

  // Welcome screen shows the one-click "Настроить AI-провайдера и ключ" CTA
  const cta = p.getByTestId("setup-provider-cta");
  await cta.waitFor({ timeout: 15000 });
  await cta.click();

  // 2. Studio opens straight on "Модели и расходы" with the add-provider form already open
  await p.getByTestId("vault-form").waitFor({ state: "visible", timeout: 15000 });
  await p.getByTestId("vault-name").fill("Claude Proxy (кеш)");
  await p.getByTestId("vault-kind").selectOption("anthropic_compat");
  await p.getByTestId("vault-url").fill("https://ant-proxy.example/v1/messages");
  await p.getByTestId("vault-model").fill("claude-sonnet-4-6");
  await p.getByTestId("vault-key").fill("sk-ant-ui-test-key-0001");
  assert.equal(await p.getByTestId("vault-cache").isChecked(), true);
  await p.getByTestId("vault-save").click();

  // Verify card appears with Prompt Cache badge, masked key, and active default badge
  await p.getByText("Claude Proxy (кеш)", { exact: true }).waitFor();
  await p.getByText("Prompt Cache", { exact: true }).waitFor();
  await p.getByText("★ Основной", { exact: true }).waitFor();

  // 3. Click "Проверить" -> mock verifies anthropic-beta + cache_control ephemeral
  await p.getByTestId("vault-test").first().click();
  await p.getByText(/OK · .*кеш: \+120 \/ чт\. 840/).waitFor({ timeout: 10000 });

  // 4. Add a second provider: Custom OpenAI-compatible (OpenRouter / DeepSeek)
  await p.getByTestId("vault-add").click();
  await p.getByTestId("vault-name").fill("OpenRouter DeepSeek");
  await p.getByTestId("vault-kind").selectOption("openai_compat");
  await p.getByTestId("vault-url").fill("https://openrouter.example/api/v1");
  await p.getByTestId("vault-model").fill("deepseek/deepseek-chat");
  await p.getByTestId("vault-key").fill("sk-or-ui-test-key-0002");
  if (await p.getByTestId("vault-default").isChecked()) {
    await p.getByTestId("vault-default").uncheck();
  }
  await p.getByTestId("vault-save").click();
  await p.getByText("OpenRouter DeepSeek", { exact: true }).waitFor();

  // 5. Close Studio and send a chat message -> routed to Anthropic-compatible with Prompt Caching
  await p.getByRole("button", { name: "Закрыть студию" }).click();
  await p.getByLabel("Задание").fill("Первый тест с кешем");
  await p.getByRole("button", { name: "Отправить" }).click();
  await p
    .locator(".history")
    .getByText("Ответ от Anthropic с кешем", { exact: true })
    .waitFor({ timeout: 25000 });

  // 6. Open Settings -> "Провайдеры и API-ключи", verify cached tokens recorded, refresh /models & capture desktop screenshot
  await p.getByTestId("sidebar-settings").click();
  await p.getByTestId("settings-providers").click();
  await p.getByText(/кеш: чт\. 840 \/ зап\. 120/).waitFor({ timeout: 10000 });
  await p.getByTestId("vault-refresh-models").first().click();
  await p.getByText("Получено 2 моделей").waitFor({ timeout: 10000 });

  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc5-ios-providers.png" });
  }

  // Open 3-step Wizard and verify Cloud Providers + Local Servers templates render
  await p.getByTestId("vault-wizard-open").click();
  await p.getByText("Cloud Providers", { exact: true }).waitFor();
  await p.getByText("DeepSeek", { exact: true }).waitFor();
  await p.getByText("Local Servers", { exact: true }).waitFor();
  await p.getByText("Ollama", { exact: true }).waitFor();
  await p.locator(".ios-sheet .ios-navbar-back").last().click();

  // Switch default to OpenRouter DeepSeek with 1 click (zero server restart)
  await p.getByTestId("vault-make-default").first().click();
  await p.getByText("Основной провайдер переключён мгновенно.").waitFor();
  await p.getByTestId("studio-back-btn").click();
  await p.getByTestId("settings-providers").waitFor();
  await p.locator(".ios-navbar-back").click();

  // Send a second message -> routed immediately to OpenAI-compatible custom endpoint
  await p.getByLabel("Задание").fill("Второй тест через OpenRouter");
  await p.getByRole("button", { name: "Отправить" }).click();
  await p
    .locator(".history")
    .getByText("Ответ от кастомного OpenAI API", { exact: true })
    .waitFor({ timeout: 25000 });

  // 7. Verify iPhone 390px layout (no horizontal overflow, 5-tab iOS TabBar + iOS Settings sheet)
  for (const width of [320, 375, 390, 430]) {
    await p.setViewportSize({ width, height: 844 });
    const overflow = await p.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(overflow <= 2, `Horizontal overflow ${overflow}px at ${width}px`);
  }
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByTestId("ios-tab-settings").waitFor({ state: "visible" });
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc5-ios-mobile-chat.png" });
  }
  await p.getByTestId("ios-tab-settings").click();
  await p.getByText("Оформление и физика", { exact: true }).waitFor();
  await p.waitForTimeout(450);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc5-ios-settings.png" });
  }

  const fatal = errors.filter(
    (e) =>
      !/SSL certificate error|Failed to register a ServiceWorker|An unknown error occurred when fetching the script|status of 401/i.test(
        e,
      ),
  );
  assert.deepEqual(fatal, []);
  console.log(
    "PASS: Zero-.env-keys start -> Web UI Anthropic-compat + Prompt Cache -> test & chat with cache ledger -> live switch to custom OpenAI-compat -> chat reply",
  );
} catch (err) {
  console.error("CAPTURED CONSOLE/PAGE ERRORS:", errors);
  throw err;
} finally {
  await b.close();
}

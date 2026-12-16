import assert from "node:assert/strict";
import chromium from "@sparticuz/chromium";
import { chromium as browser } from "@playwright/test";

const run = await browser.launch({
  executablePath: await chromium.executablePath(),
  args: chromium.args,
});
const ctx = await run.newContext({
  ignoreHTTPSErrors: true,
  viewport: { width: 1366, height: 860 },
});
const p = await ctx.newPage();

try {
  await p.goto(`https://${process.env.DOMAIN}/`);
  await p.getByTestId("cyber-auth").waitFor();
  await p.waitForTimeout(350);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v22-cyber-login-desktop.png" });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForTimeout(250);
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v22-cyber-login-iphone.png" });
    await p.setViewportSize({ width: 1366, height: 860 });
    await p.waitForTimeout(200);
  }
  await p.getByLabel("Password").fill(process.env.APP_PASSWORD);
  await p.getByLabel("Google Authenticator").fill(process.env.TEST_OTP);
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.getByText("RC6 feature demo").first().waitFor();
  await p.getByText("RC6 feature demo").first().click();

  // 1. RichMarkdown: KaTeX + Mermaid SVG + HTML Widget + Code Copy
  await p.getByTestId("katex-block").waitFor();
  await p.getByText("Mermaid diagram").waitFor();
  await p.getByTestId("html-widget-card").waitFor();
  await p.getByRole("button", { name: "Copy" }).first().waitFor();

  // 2. ThinkingBlock expand
  await p.getByTestId("thinking-block").locator("button").click();
  await p.getByText("Step 1: Checked Einstein's formula.").waitFor();

  // 3. RC8 Linux Autonomous Tools toggle + ToolLiveSheet open & close
  const linuxToggle = p.getByTestId("chat-tools-toggle");
  await linuxToggle.waitFor();
  if (!(await linuxToggle.innerText()).includes("Auto")) {
    throw new Error("Expected Linux Auto toggle");
  }
  await linuxToggle.click();
  await p.waitForFunction(() => document.querySelector('[data-testid="chat-tools-toggle"]')?.textContent?.includes("Off"));
  await linuxToggle.click();
  await p.waitForFunction(() => document.querySelector('[data-testid="chat-tools-toggle"]')?.textContent?.includes("Auto"));

  await p.getByTestId("tool-live-pill").click();
  await p.getByText("Tools at work").waitFor();
  await p.getByText(/Python \(Linux\)/).waitFor();
  await p.getByText(/Linux command/).waitFor();
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc8-chat-linux.png" });
  }
  await p.getByRole("button", { name: "Back" }).click();

  // 4. UserAskCard answer
  await p.getByTestId("user-ask-card").waitFor();
  await p.getByRole("button", { name: /PDF report/ }).click();
  await p.getByText("Answer: PDF report").waitFor();

  // 5. 1-tap MemoryWriteRevoker
  await p.getByTestId("memory-revoker-chip").waitFor();
  await p.getByTestId("memory-revoker-chip").getByRole("button", { name: "Cancel" }).click();
  await p.getByText("Undone: Communication tone").waitFor();

  // Save desktop 2.0 RC1 Telegram Liquid Glass Chat screenshot
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v2-desktop-chat.png" });
  }

  // 6. Message selection share bar + Reply quote bar
  await p.getByRole("button", { name: "Reply with quote" }).first().click();
  await p.getByTestId("reply-quote-bar").waitFor();
  await p.getByRole("button", { name: "Remove quote" }).click();

  await p.getByTestId("header-select-btn").click();
  await p.getByText("Select this message").first().click();
  await p.getByTestId("chat-share-bar").waitFor();
  await p.getByTestId("chat-share-bar").getByRole("button", { name: "Done" }).click();

  // 6b. RC7 Live Browser Watch overlay (LIVE CDP badge, direct keyboard bar, +5 min, Save session)
  await p.getByRole("button", { name: "Watch browser" }).click();
  await p.getByTestId("watch-live-badge").waitFor();
  await p.getByTestId("watch-direct-kbd").waitFor();
  await p.getByTestId("watch-extend-btn").waitFor();
  await p.getByTestId("watch-save-session-btn").waitFor();
  await p.waitForTimeout(250);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc7-live-browser.png" });
  }
  p.once("dialog", (d) => d.accept());
  await p.getByRole("button", { name: "Close viewing" }).click();

  // 7. Mobile viewport (390px) -> check zero horizontal overflow + screenshot iPhone Liquid Glass Chat
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(300);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `Horizontal overflow at 390px: ${overflow}`);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v2-iphone-chat.png" });
  }

  // Open Settings ONCE and verify 2.0 RC1 deterministic Back-to-Settings stack (NO kicking back to chat!)
  await p.getByTestId("ios-tab-settings").click();
  await p.getByTestId("settings-usage").waitFor();
  await p.waitForTimeout(450);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v2-iphone-settings.png" });
  }

  // Open Usage Analytics -> Back returns straight to Settings!
  await p.getByTestId("settings-usage").click();
  await p.getByTestId("usage-stats-sheet").waitFor();
  await p.getByText("Cache savings").waitFor();
  await p.waitForTimeout(350);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/rc6-usage-stats.png" });
  }
  await p.locator(".ios-sheet-backdrop:not(.closing) .ios-navbar-back").last().click();
  await p.getByTestId("settings-soul").waitFor();

  // Open every Settings sub-sheet WITHOUT reopening Settings tab -> Back ALWAYS returns to Settings!
  for (const [tid, sheetTid] of [
    ["settings-soul", "soul-settings-sheet"],
    ["settings-mcp", "mcp-hub-sheet"],
    ["settings-env", "env-vars-sheet"],
    ["settings-backups", "backup-center-sheet"],
    ["settings-groups", "model-groups-sheet"],
    ["settings-helper", "helper-sheet"],
    ["settings-context", "session-context-sheet"],
    ["settings-passkeys", "passkeys-sheet"],
    ["settings-voice", "voice-mode-stage"],
  ]) {
    await p.getByTestId(tid).click();
    await p.getByTestId(sheetTid).waitFor();
    await p.locator(".ios-sheet-backdrop:not(.closing) .ios-navbar-back").last().click();
    await p.getByTestId("settings-providers").waitFor();
  }

  // Direct Studio system page (Providers) from Settings -> Back returns straight to Settings, NOT Studio!
  await p.getByTestId("settings-providers").click();
  await p.getByTestId("studio-back-btn").waitFor();
  await p.getByTestId("studio-back-btn").click();
  await p.getByTestId("settings-providers").waitFor();

  // Verify OLED + Solid Glass + Reduced Motion toggles (Shawarma-Native-Kit)
  await p.getByRole("tab", { name: "OLED" }).click();
  await p.waitForFunction(() => document.documentElement.dataset.theme === "oled");
  await p.getByRole("tab", { name: "Opaque" }).click();
  await p.waitForFunction(() => document.documentElement.dataset.glass === "off");
  await p.getByRole("tab", { name: "Liquid Glass" }).click();
  await p.waitForFunction(() => !document.documentElement.dataset.glass);
  await p.getByRole("tab", { name: "Reduced" }).click();
  await p.waitForFunction(() => document.documentElement.dataset.motion === "reduced");
  await p.getByRole("tab", { name: "Smooth springs" }).click();
  await p.waitForFunction(() => !document.documentElement.dataset.motion);

  // Switch to Dark theme & capture Desktop Dark Liquid Glass screenshot
  await p.getByRole("tab", { name: "Dark" }).click();
  await p.locator(".ios-sheet-backdrop:not(.closing) .ios-navbar-back").last().click();
  await p.setViewportSize({ width: 1366, height: 840 });
  await p.waitForTimeout(350);
  if (process.env.SCREEN_DIR) {
    await p.screenshot({ path: process.env.SCREEN_DIR + "/v2-desktop-dark.png" });
  }

  console.log("PASS: 2.0 RC2 full Chromium E2E (Cyberpunk AI Login, Native Kit springs/FLIP/OLED/Solid/Motion, Quote reply, Back-stack, RC8/RC7/RC6)");
} finally {
  await run.close();
}

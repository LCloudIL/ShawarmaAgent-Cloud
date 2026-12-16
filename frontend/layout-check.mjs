// RC5 static invariants: safe-area spent once per chrome region,
// shell shrinks only for a keyboard, Retrowave wiring present.
// Run: node layout-check.mjs  (no browser, no network)
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const base = read("./src/design2/base.css");
const chrome = read("./src/design2/chrome.css");
const surfaces = read("./src/design2/surfaces.css");
const viewport = read("./src/native/viewport.ts");
const app = read("./src/design2/App.tsx");
const settings = read("./src/design2/SettingsView.tsx");
const main = read("./src/main.tsx");
const legacySettings = read("./src/SettingsView.tsx");
const materials = read("./src/native/materials.css");

// Shell: full viewport by default, vv pin only under .vv-kb-open.
assert.match(base, /\.d-root \{\s*position: fixed;[^}]*height: var\(--app-h, 100lvh\);/s);
assert.match(viewport, /screen\.height/);
assert.match(settings, /"Суб-агенты и команды", 2,/);
assert.match(base, /\.d-root\.vv-kb-open \{[^}]*height: var\(--vv-h/s);
assert.doesNotMatch(base, /\.d-root \{[^}]*height: var\(--vv-h/s);
// followViewport must not set --vv-h without a keyboard.
const kbGate = viewport.indexOf("if (!kbOpen)");
const setH = viewport.indexOf('setProperty("--vv-h"');
assert.ok(kbGate > -1 && setH > kbGate, "vv-h set only after kb gate");
// Tab pill: safe-area as margin below, never padding inside.
assert.match(chrome, /\.d2c-sections \{[^}]*margin-bottom: var\(--chrome-bottom\)/s);
assert.doesNotMatch(chrome, /\.d2c-sections \{[^}]*padding-bottom: max\(5px, env\(safe-area/s);
// Inbox grid: exactly the four children, safe-top once.
assert.match(chrome, /grid-template-rows: auto auto minmax\(0, 1fr\) auto;/);
assert.match(chrome, /\.d2c-inbox \{[^}]*padding-top: var\(--sa-top\);[^}]*padding-bottom: 0;/s);
// Composer: one chrome-bottom; 7px above keyboard, high specificity.
assert.match(base, /\.d-foot \{[^}]*var\(--chrome-bottom\)/s);
assert.match(base, /\.d-root\.vv-kb-open \.d-foot \{\s*padding-bottom: 7px;/);
assert.doesNotMatch(base, /vv-kb-open \.d-foot \{[^}]*safe-area/s);
// Public edition: no Cloud tab/pane anywhere in the shell.
for (const [name, src] of [["app", app], ["main", main], ["surfaces", surfaces], ["base", base]])
  assert.doesNotMatch(src, /cloudOpen|cloud-pane|tab-cloud/, name);
// Sheets: fullscreen height from fixed backdrop, safe-top once.
assert.match(surfaces, /\.ios-sheet\.fullscreen \{[^}]*height: 100%;[^}]*padding-top: var\(--sa-top\)/s);
// Retrowave everywhere the theme lives + motion/hidden guards.
for (const [name, src] of [["app", app], ["main", main]])
  assert.match(src, /saved === "retrowave"/, name);
assert.match(settings, /retrowave: "Retrowave"/);
assert.match(legacySettings, /value: "retrowave"/);
for (const [name, css] of [["base", base], ["materials", materials]]) {
  assert.match(css, /data-theme="retrowave"/, name);
  assert.match(css, /rw-grid/, name);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*:root\[data-theme="retrowave"\] body::after|\[data-theme="retrowave"\] body::after \{ animation: none/, name);
  assert.match(css, /data-motion="reduced"\] body::after/, name);
  assert.match(css, /data-doc-hidden="true"\] body::after \{\s*animation-play-state: paused/, name);
}
assert.match(viewport, /watchDocumentVisibility/);
// Global settings: platform entry, no silent chat creation.
assert.match(settings, /Платформа · глобально/);
assert.match(settings, /onOpenPlatform/);
assert.match(app, /onOpenPlatform=\{\(\) => \{/);
assert.doesNotMatch(app, /createChat=\{async \(\) => \{\s*const result = await api/);
assert.match(app, /setDefaultsOpen\(true\)/);
assert.match(settings, /Design 2 · 2\.0\.0-rc\.5-public/);
console.log("PASS layout invariants (safe-area once, kb-only vv, retrowave, global platform)");

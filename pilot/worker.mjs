import { chromium } from "playwright-core";
import { serve } from "./bridge.mjs";
await serve("/pilot", () =>
  chromium.launch({ headless: true, chromiumSandbox: true }),
);

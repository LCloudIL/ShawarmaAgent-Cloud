import local from "../frontend/node_modules/@sparticuz/chromium/build/index.js";
import { chromium } from "playwright-core";
import { serve } from "./bridge.mjs";
const executablePath = await local.executablePath();
await serve(
  process.argv[2],
  () => chromium.launch({ executablePath, args: local.args }),
  true,
);

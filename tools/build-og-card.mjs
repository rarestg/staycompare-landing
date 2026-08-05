// Renders tools/og-card.html into public/og-card.png (1200x630).
//
//   node tools/build-og-card.mjs
//
// Rendered at 2x and downsampled, which keeps the type crisper than a 1x pass.
// Needs network access: the card loads the same two Google Fonts as the site.
import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SOURCE = path.join(ROOT, "tools/og-card.html");
const TARGET = path.join(ROOT, "public/og-card.png");
const DOUBLE = path.join(ROOT, "public/og-card@2x.png");

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1200, height: 630 },
  deviceScaleFactor: 2,
});
await page.goto(`file://${SOURCE}`, { waitUntil: "load" });
await page.evaluate(async () => {
  await document.fonts.ready;
});

const box = await page.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  scrollHeight: document.documentElement.scrollHeight,
}));
if (box.scrollWidth !== 1200 || box.scrollHeight !== 630) {
  throw new Error(`card must be exactly 1200x630, got ${box.scrollWidth}x${box.scrollHeight}`);
}

await page.screenshot({ path: DOUBLE });
await browser.close();

execFileSync("magick", [
  DOUBLE,
  "-filter", "Lanczos",
  "-resize", "1200x630",
  "-strip",
  "-colors", "128",
  "-define", "png:compression-level=9",
  TARGET,
]);
await rm(DOUBLE);

console.log(`wrote ${TARGET}`);

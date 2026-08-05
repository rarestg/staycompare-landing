// Renders tools/og-card.html into public/og-card.png (1200x630).
//
//   node tools/build-og-card.mjs
//
// Rendered at 2x and downsampled, which keeps the type crisper than a 1x pass.
//
// Needs: network access (the card loads the same two Google Fonts as the site),
// Playwright's Chromium (`npx playwright install chromium`), and ImageMagick 7
// on PATH as `magick`. A card rendered in fallback faces is worse than no
// rebuild at all, so a missing webfont fails the build rather than shipping.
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
const failedRequests = [];
page.on("requestfailed", (request) => {
  failedRequests.push(`${request.url()}: ${request.failure()?.errorText ?? "unknown"}`);
});
page.on("response", (response) => {
  if (!response.ok() && !response.request().isNavigationRequest()) {
    failedRequests.push(`${response.status()} ${response.url()}`);
  }
});

await page.goto(`file://${SOURCE}`, { waitUntil: "load" });
await page.evaluate(async () => {
  await document.fonts.ready;
});

// Checked before the CDP session opens: DevTools re-reads the document, and over
// file:// that read is reported as a failed request even though the page loaded fine.
if (failedRequests.length > 0) {
  throw new Error(`card resources failed to load:\n  ${failedRequests.join("\n  ")}`);
}

// Overflow can be clipped by `overflow: hidden` on <body> while the root element
// still measures a tidy 1200x630, so ask both.
const rendered = await page.evaluate(() => ({
  scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  scrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
  missingFaces: [],
}));

// Ask what actually painted, not what was requested. document.fonts.check() answers
// true for a face that was never loaded — strip `ital,` from the card's font URL and
// it still says yes while Chromium quietly slants the roman, which would ship a fake
// oblique. CSS.getPlatformFontsForNode reports the real font behind the glyphs, so a
// synthesised oblique shows up as JetBrainsMono-Bold and fails the build.
const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable");
await cdp.send("CSS.enable");
const { root } = await cdp.send("DOM.getDocument");

for (const [selector, expected, name] of [
  [".line", "PlusJakartaSans-SemiBold", "Plus Jakarta Sans 600"],
  [".mark", "JetBrainsMono-Bold", "JetBrains Mono 700"],
  [".url", "JetBrainsMono-BoldItalic", "JetBrains Mono 700 italic"],
]) {
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
  if (fonts.length !== 1 || !fonts[0].isCustomFont || fonts[0].postScriptName !== expected) {
    const actual = fonts.map((font) => font.postScriptName).join(", ") || "none";
    rendered.missingFaces.push(`${name} (rendered as ${actual})`);
  }
}

if (rendered.missingFaces.length > 0) {
  throw new Error(`webfonts did not load: ${rendered.missingFaces.join(", ")}`);
}
if (rendered.scrollWidth !== 1200 || rendered.scrollHeight !== 630) {
  throw new Error(
    `card must be exactly 1200x630, got ${rendered.scrollWidth}x${rendered.scrollHeight}`,
  );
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

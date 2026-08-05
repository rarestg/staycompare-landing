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

const rendered = await page.evaluate(async () => {
  const faces = [
    ['600 106px "Plus Jakarta Sans"', "Plus Jakarta Sans 600"],
    ['700 40px "JetBrains Mono"', "JetBrains Mono 700"],
    ['italic 700 30px "JetBrains Mono"', "JetBrains Mono 700 italic"],
  ];
  // Load before checking: document.fonts.check() reports a false miss for a face
  // the page is not currently painting.
  await Promise.all(faces.map(([face]) => document.fonts.load(face, "Stay")));
  const missingFaces = faces
    .filter(([face]) => !document.fonts.check(face))
    .map(([, name]) => name);

  // check() alone cannot see a face that was never requested: drop `ital,` from
  // the Google Fonts URL and it still answers true while Chromium quietly slants
  // the roman. The address is the only italic on the card, so verify a real
  // italic FontFace actually loaded.
  const realItalic = [...document.fonts].some(
    (face) =>
      face.family === "JetBrains Mono" && face.style === "italic" && face.status === "loaded",
  );
  if (!realItalic) missingFaces.push("JetBrains Mono italic (synthesised oblique)");

  return {
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    missingFaces,
  };
});

if (failedRequests.length > 0) {
  throw new Error(`card resources failed to load:\n  ${failedRequests.join("\n  ")}`);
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

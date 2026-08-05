// Renders public/icon.svg into the raster icons the browsers ask for.
//
//   node tools/build-icons.mjs
//
// Produces public/favicon.ico (16/32/48), public/icon-192.png and
// public/apple-touch-icon.png. Chromium does the rasterising because
// ImageMagick's built-in SVG renderer is not faithful; `magick` only assembles
// the .ico and flattens the Apple tile.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const ICO_SIZES = [16, 32, 48];

const svg = (await readFile(path.join(PUBLIC, "icon.svg"), "utf8")).trim();
const work = await mkdtemp(path.join(tmpdir(), "staycompare-icons-"));
const browser = await chromium.launch();

async function render(size) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  await page.setContent(
    `<style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    { waitUntil: "load" },
  );
  const file = path.join(work, `icon-${size}.png`);
  await page.screenshot({ path: file, omitBackground: true });
  await page.close();
  return file;
}

const icoFrames = [];
for (const size of ICO_SIZES) icoFrames.push(await render(size));
execFileSync("magick", [...icoFrames, path.join(PUBLIC, "favicon.ico")]);

execFileSync("magick", [await render(192), "-strip", path.join(PUBLIC, "icon-192.png")]);

// iOS masks its own corners and does not honour transparency, so the Apple tile
// is the same mark flattened onto the pear field.
execFileSync("magick", [
  await render(180),
  "-background",
  "#f6ce00",
  "-flatten",
  "-strip",
  path.join(PUBLIC, "apple-touch-icon.png"),
]);

await browser.close();
await rm(work, { recursive: true, force: true });
console.log("wrote favicon.ico, icon-192.png, apple-touch-icon.png");

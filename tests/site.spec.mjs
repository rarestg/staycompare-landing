import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const ROOT_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const PAGES = [
  {
    name: "landing",
    file: "index.html",
    localResources: ["index.html", "landing.css", "styles.css", "tokens.css", "compass.svg"],
  },
  {
    name: "privacy",
    file: "privacy.html",
    localResources: ["privacy.html", "legal.css", "styles.css", "tokens.css", "compass.svg"],
  },
  {
    name: "terms",
    file: "terms.html",
    localResources: ["terms.html", "legal.css", "styles.css", "tokens.css", "compass.svg"],
  },
];
const AXE_VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
];
const RESPONSIVE_WIDTHS = [
  320,
  375,
  414,
  479,
  480,
  481,
  639,
  640,
  641,
  768,
  831,
  832,
  833,
  959,
  960,
  961,
  1280,
  1439,
  1440,
  1441,
  1920,
];
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

test.use({ contextOptions: { reducedMotion: "reduce" } });

function localPageUrl(file) {
  return pathToFileURL(path.join(ROOT_DIR, file)).href;
}

async function settlePage(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}

function trackLoadProblems(page) {
  const pageErrors = [];
  const consoleErrors = [];
  const failedLocalRequests = [];
  const badLocalResponses = [];
  const loadedLocalResources = new Set();

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).protocol !== "file:") return;
    failedLocalRequests.push(
      `${request.url()}: ${request.failure()?.errorText ?? "unknown failure"}`,
    );
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.protocol !== "file:") return;

    loadedLocalResources.add(path.basename(fileURLToPath(url)));
    if (!response.ok()) {
      badLocalResponses.push(`${response.status()} ${response.url()}`);
    }
  });

  return {
    pageErrors,
    consoleErrors,
    failedLocalRequests,
    badLocalResponses,
    loadedLocalResources,
  };
}

async function expectLocalReferencesAndFragments(page) {
  const references = await page.locator("[href], [src]").evaluateAll((elements) =>
    elements.flatMap((element) =>
      ["href", "src"]
        .filter((attribute) => element.hasAttribute(attribute))
        .map((attribute) => ({
          attribute,
          tag: element.tagName.toLowerCase(),
          value: element.getAttribute(attribute),
        })),
    ),
  );
  const idsByPath = new Map([
    [
      fileURLToPath(new URL(page.url())),
      new Set(await page.locator("[id]").evaluateAll((elements) => elements.map(({ id }) => id))),
    ],
  ]);
  let fragmentPage;

  try {
    for (const reference of references) {
      const resolvedUrl = new URL(reference.value, page.url());
      if (resolvedUrl.protocol !== "file:") continue;

      const assetUrl = new URL(resolvedUrl);
      assetUrl.hash = "";
      assetUrl.search = "";
      const assetPath = fileURLToPath(assetUrl);
      const relativePath = path.relative(ROOT_DIR, assetPath);
      const label = `${reference.tag}[${reference.attribute}="${reference.value}"]`;

      expect(
        !relativePath.startsWith("..") && !path.isAbsolute(relativePath),
        `${label} must stay inside the repository`,
      ).toBe(true);

      const target = await stat(assetPath);
      expect(target.isFile(), `${label} must resolve to a file`).toBe(true);

      if (!resolvedUrl.hash) continue;

      const fragment = decodeURIComponent(resolvedUrl.hash.slice(1));
      if (!idsByPath.has(assetPath)) {
        fragmentPage ??= await page.context().newPage();
        await fragmentPage.goto(assetUrl.href, { waitUntil: "load" });
        await settlePage(fragmentPage);
        idsByPath.set(
          assetPath,
          new Set(
            await fragmentPage
              .locator("[id]")
              .evaluateAll((elements) => elements.map(({ id }) => id)),
          ),
        );
      }

      expect(
        idsByPath.get(assetPath).has(fragment),
        `${label} must resolve to #${fragment}`,
      ).toBe(true);
    }
  } finally {
    await fragmentPage?.close();
  }
}

async function expectSemanticContracts(page) {
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("banner")).toHaveCount(1);
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("contentinfo")).toHaveCount(1);

  const navs = await page.locator("nav").all();
  expect(navs.length, "page must contain navigation landmarks").toBeGreaterThan(0);
  for (const nav of navs) {
    await expect(nav).toHaveAccessibleName(/\S/);
  }
  for (const imageRole of await page.locator('[role="img"]').all()) {
    await expect(imageRole).toHaveAccessibleName(/\S/);
  }

  expect(
    await page.locator("img").evaluateAll((images) =>
      images.every((image) => image.hasAttribute("alt")),
    ),
    "every img must have an alt attribute",
  ).toBe(true);
}

async function expectKeyboardFocusTreatment(page) {
  const controls = [];
  for (const control of await page.locator(FOCUSABLE_SELECTOR).all()) {
    if (await control.isVisible()) controls.push(control);
  }

  expect(controls.length, "page must expose visible keyboard controls").toBeGreaterThan(0);
  await page.evaluate(() => document.activeElement?.blur());

  for (const control of controls) {
    const unfocusedShadow = await control.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    );
    await page.keyboard.press("Tab");
    const focus = await control.evaluate(
      (element, shadowAtRest) => {
        const style = getComputedStyle(element);
        const outlineIsVisible =
          style.outlineStyle !== "none" &&
          Number.parseFloat(style.outlineWidth) > 0 &&
          style.outlineColor !== "rgba(0, 0, 0, 0)" &&
          style.outlineColor !== "transparent";
        const focusShadowIsVisible =
          style.boxShadow !== "none" && style.boxShadow !== shadowAtRest;

        return {
          active: element === document.activeElement,
          focusVisible: element.matches(":focus-visible"),
          label: element.getAttribute("aria-label") || element.textContent.trim(),
          treatmentVisible: outlineIsVisible || focusShadowIsVisible,
        };
      },
      unfocusedShadow,
    );

    expect(focus.active, `${focus.label} must be reached in DOM order by Tab`).toBe(true);
    expect(focus.focusVisible, `${focus.label} must match :focus-visible`).toBe(true);
    expect(focus.treatmentVisible, `${focus.label} must show a focus treatment`).toBe(true);
  }
}

for (const pageDefinition of PAGES) {
  test(`${pageDefinition.name} page resources, links, semantics, and focus`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const loadProblems = trackLoadProblems(page);

    await page.goto(localPageUrl(pageDefinition.file), { waitUntil: "load" });
    await settlePage(page);

    expect(loadProblems.pageErrors, "page errors").toEqual([]);
    expect(loadProblems.consoleErrors, "console errors").toEqual([]);
    expect(loadProblems.failedLocalRequests, "failed local requests").toEqual([]);
    expect(loadProblems.badLocalResponses, "bad local responses").toEqual([]);
    expect(
      [...loadProblems.loadedLocalResources].sort(),
      "nested CSS and image resources",
    ).toEqual([...pageDefinition.localResources].sort());

    for (const image of await page.locator('img[src="compass.svg"]').all()) {
      await image.evaluate((element) => element.decode());
      expect(await image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    }

    await expectLocalReferencesAndFragments(page);
    await expectSemanticContracts(page);
    await expectKeyboardFocusTreatment(page);

    expect(loadProblems.pageErrors, "page errors after interactions").toEqual([]);
    expect(loadProblems.consoleErrors, "console errors after interactions").toEqual([]);
    expect(loadProblems.failedLocalRequests, "failed local requests after interactions").toEqual(
      [],
    );
  });

  for (const viewport of AXE_VIEWPORTS) {
    test(`${pageDefinition.name} page Axe at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(localPageUrl(pageDefinition.file), { waitUntil: "load" });
      await settlePage(page);

      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations, "Axe violations").toEqual([]);

      if (results.incomplete.length > 0) {
        const summary = results.incomplete
          .map((result) => `${result.id} (${result.nodes.length})`)
          .join(", ");
        console.warn(
          `[axe incomplete] ${pageDefinition.file} ${viewport.width}x${viewport.height}: ${summary}`,
        );
      }
    });
  }

  test(`${pageDefinition.name} page responsive contracts`, async ({ page }) => {
    await page.setViewportSize({ width: RESPONSIVE_WIDTHS[0], height: 1000 });
    await page.goto(localPageUrl(pageDefinition.file), { waitUntil: "load" });
    await settlePage(page);

    for (const width of RESPONSIVE_WIDTHS) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );

      const result = await page.evaluate(() => {
        const wrappedLabels = [];

        for (const element of document.querySelectorAll(".btn, .nav-link")) {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const visible =
            box.width > 0 &&
            box.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            style.opacity !== "0";
          if (!visible) continue;

          const range = document.createRange();
          range.selectNodeContents(element);
          const lineTops = [];
          for (const rect of range.getClientRects()) {
            if (rect.width === 0 || rect.height === 0) continue;
            if (!lineTops.some((top) => Math.abs(top - rect.top) < 1)) {
              lineTops.push(rect.top);
            }
          }

          if (lineTops.length !== 1) {
            wrappedLabels.push({
              label: element.textContent.trim(),
              lineCount: lineTops.length,
            });
          }
        }

        return {
          bodyScrollWidth: document.body.scrollWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          innerWidth,
          wrappedLabels,
        };
      });

      expect(
        Math.max(result.documentScrollWidth, result.bodyScrollWidth),
        `${pageDefinition.file} must not overflow at ${width}px`,
      ).toBeLessThanOrEqual(result.innerWidth);
      expect(
        result.wrappedLabels,
        `${pageDefinition.file} clickable labels must remain one line at ${width}px`,
      ).toEqual([]);
    }
  });
}

test("landing hero fits the 1280x800 first viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
  await settlePage(page);

  const layout = await page.evaluate(() => {
    const bounds = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return {
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        top: rect.top,
      };
    };
    const hero = document.querySelector(".hero");
    const heroStyle = getComputedStyle(hero);

    return {
      header: bounds(".site-nav"),
      hero: bounds(".hero"),
      essentials: {
        heading: bounds(".hero h1"),
        lede: bounds(".hero .lede"),
        primaryCta: bounds(".hero__copy > .btn"),
        proof: bounds(".hero__proof"),
      },
      innerHeight,
      innerWidth,
      paddingBottom: Number.parseFloat(heroStyle.paddingBottom),
      paddingTop: Number.parseFloat(heroStyle.paddingTop),
    };
  });

  expect(layout.hero.top, "hero must begin below the header").toBeGreaterThanOrEqual(
    layout.header.bottom - 0.5,
  );
  for (const [name, bounds] of Object.entries(layout.essentials)) {
    expect(bounds.top, `${name} must not overlap the header`).toBeGreaterThanOrEqual(
      layout.header.bottom,
    );
    expect(bounds.bottom, `${name} must fit vertically`).toBeLessThanOrEqual(layout.innerHeight);
    expect(bounds.left, `${name} must fit on the left`).toBeGreaterThanOrEqual(0);
    expect(bounds.right, `${name} must fit on the right`).toBeLessThanOrEqual(layout.innerWidth);
  }
  expect(layout.paddingBottom, "hero bottom padding must anchor it to the next section").toBeGreaterThanOrEqual(
    layout.paddingTop * 1.3,
  );
});

test("hero headline stays within four lines on wide viewports", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
  await settlePage(page);

  const headline = await page.evaluate(() => {
    const h1 = document.querySelector(".hero h1");
    const range = document.createRange();
    range.selectNodeContents(h1);
    const tops = [];

    for (const rect of range.getClientRects()) {
      if (rect.width === 0 || rect.height === 0) continue;
      if (!tops.some((top) => Math.abs(top - rect.top) < 2)) tops.push(rect.top);
    }

    return {
      lineCount: tops.length,
      overflows: h1.getBoundingClientRect().width > h1.parentElement.getBoundingClientRect().width,
      text: h1.textContent.trim(),
    };
  });

  expect(
    headline.lineCount,
    `hero headline "${headline.text}" must not stack past four lines`,
  ).toBeLessThanOrEqual(4);
  expect(headline.overflows, "hero headline must stay inside its column").toBe(false);
});

test("decision slot spans the content column", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
  await settlePage(page);

  const edges = await page.evaluate(() => {
    const section = document.querySelector(".decision-workbench .section__inner");
    const style = getComputedStyle(section);
    const box = section.getBoundingClientRect();

    return {
      columnLeft: box.left + Number.parseFloat(style.paddingLeft),
      columnRight: box.right - Number.parseFloat(style.paddingRight),
      heading: document.querySelector(".decision-workbench .section-head h2").getBoundingClientRect()
        .left,
      slot: (({ left, right }) => ({ left, right }))(
        document.querySelector(".screenshot-slot--annotated").getBoundingClientRect(),
      ),
    };
  });

  expect(edges.slot.left, "decision slot must start at the heading edge").toBeCloseTo(
    edges.heading,
    1,
  );
  expect(edges.slot.left, "decision slot must start at the content column").toBeCloseTo(
    edges.columnLeft,
    1,
  );
  expect(edges.slot.right, "decision slot must end at the content column").toBeCloseTo(
    edges.columnRight,
    1,
  );
});

test.describe("with motion enabled", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  for (const width of [390, 479]) {
    test(`hero slips never cover the board at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
      await settlePage(page);
      // Stacked, the entrance is held until the chips scroll in, so there is nothing
      // to sample until the observer has fired.
      await page.locator(".board-stamp").scrollIntoViewIfNeeded();
      await expect(page.locator(".hero__proof")).toHaveClass(/is-visible/);

      // Watched across the whole dock-slip flight, not just its resting frame:
      // the entrance animates a transform, so a chip can cross the board on its
      // way in without ever overlapping it at rest. Settling the page can let
      // the animation finish first, so the animations are restarted from zero
      // here and sampled until every one of them reports finished.
      const worst = await page.evaluate(async () => {
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
          throw new Error("this check needs motion enabled");
        }

        const slot = document.querySelector(".screenshot-slot--hero");
        const chips = [...document.querySelectorAll(".source-slip, .board-stamp")];
        const animations = chips.flatMap((chip) => chip.getAnimations());

        if (animations.length !== chips.length) {
          throw new Error(
            `expected one dock-slip animation per chip, got ${animations.length} for ${chips.length}`,
          );
        }

        for (const animation of animations) {
          animation.cancel();
          animation.play();
        }

        let overlap = { area: 0, label: "" };
        let settled = false;

        while (!settled) {
          const board = slot.getBoundingClientRect();

          for (const chip of chips) {
            const box = chip.getBoundingClientRect();
            const area =
              Math.max(0, Math.min(box.right, board.right) - Math.max(box.left, board.left)) *
              Math.max(0, Math.min(box.bottom, board.bottom) - Math.max(box.top, board.top));
            if (area > overlap.area) overlap = { area, label: chip.textContent.trim() };
          }

          settled = animations.every((animation) => animation.playState === "finished");
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }

        return overlap;
      });

      expect(
        Math.round(worst.area),
        `"${worst.label}" must not cover the screenshot slot at ${width}px`,
      ).toBe(0);
    });
  }

  test("hero chips wait to be scrolled into view at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
    await settlePage(page);

    const atLoad = await page.evaluate(() => {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        throw new Error("this check needs motion enabled");
      }

      const chips = [...document.querySelectorAll(".source-slip, .board-stamp")];

      return {
        animations: chips.flatMap((chip) => chip.getAnimations()).length,
        count: chips.length,
        opacities: chips.map((chip) => getComputedStyle(chip).opacity),
        revealed: document.querySelector(".hero__proof").classList.contains("is-visible"),
        stampTop: document.querySelector(".board-stamp").getBoundingClientRect().top,
        viewportHeight: window.innerHeight,
      };
    });

    expect(atLoad.count, "the hero must carry four chips").toBe(4);
    expect(
      atLoad.stampTop,
      "the chips must start below the fold or this check proves nothing",
    ).toBeGreaterThan(atLoad.viewportHeight);
    expect(atLoad.revealed, "the hero proof must not be revealed at load").toBe(false);
    expect(atLoad.animations, "held chips must have no animation to burn through").toBe(0);
    expect(atLoad.opacities, "held chips must stay invisible").toEqual(["0", "0", "0", "0"]);

    // Long enough to outlast the whole cascade (390ms delay + 720ms flight): the hold
    // has to be the scroll position, not a timer that would eventually fire anyway.
    await page.waitForTimeout(1200);
    expect(
      await page
        .locator(".source-slip, .board-stamp")
        .evaluateAll((chips) => chips.flatMap((chip) => chip.getAnimations()).length),
      "the entrance must wait for scroll, not for the clock",
    ).toBe(0);

    await page.locator(".board-stamp").scrollIntoViewIfNeeded();
    await expect(page.locator(".hero__proof")).toHaveClass(/is-visible/);

    const afterScroll = await page.evaluate(async () => {
      const chips = [...document.querySelectorAll(".source-slip, .board-stamp")];
      const names = chips.map((chip) =>
        chip.getAnimations().map((animation) => animation.animationName).join("+"),
      );
      let opacities = [];

      for (let frame = 0; frame < 180; frame += 1) {
        opacities = chips.map((chip) => getComputedStyle(chip).opacity);
        if (opacities.every((opacity) => opacity === "1")) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }

      return { names, opacities };
    });

    expect(afterScroll.names, "each chip must run exactly one dock-slip on reveal").toEqual([
      "dock-slip",
      "dock-slip",
      "dock-slip",
      "dock-slip",
    ]);
    expect(afterScroll.opacities, "every chip must land fully visible").toEqual([
      "1",
      "1",
      "1",
      "1",
    ]);
  });
});

test("reduced motion stays within the 120ms micro-duration", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
  await settlePage(page);

  const result = await page.evaluate(() => {
    const toMilliseconds = (value) =>
      value.split(",").map((part) => {
        const duration = part.trim();
        return duration.endsWith("ms")
          ? Number.parseFloat(duration)
          : Number.parseFloat(duration) * 1000;
      });
    const offenders = [];

    for (const element of document.querySelectorAll("*")) {
      for (const pseudo of [null, "::before", "::after"]) {
        const style = getComputedStyle(element, pseudo);
        const animationDurations = toMilliseconds(style.animationDuration);
        const transitionDurations = toMilliseconds(style.transitionDuration);
        const infinite = style.animationIterationCount
          .split(",")
          .some((count) => count.trim() === "infinite");

        if (
          Math.max(...animationDurations, ...transitionDurations) > 120.5 ||
          infinite
        ) {
          offenders.push({
            animationDuration: style.animationDuration,
            animationIterationCount: style.animationIterationCount,
            animationName: style.animationName,
            element: element.className || element.tagName.toLowerCase(),
            pseudo,
            transitionDuration: style.transitionDuration,
            transitionProperty: style.transitionProperty,
          });
        }
      }
    }

    const spatialAnimations = [
      ...document.querySelectorAll(
        ".source-slip, .board-stamp, .annotation, .statement-footer__pointer",
      ),
    ].map((element) => ({
      animationName: getComputedStyle(element).animationName,
      element: element.className,
    }));
    const navUnderline = getComputedStyle(document.querySelector(".nav-link"), "::after");

    return {
      navUnderline: {
        duration: navUnderline.transitionDuration,
        property: navUnderline.transitionProperty,
        transition: navUnderline.transition,
      },
      offenders,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      spatialAnimations,
    };
  });

  expect(result.reducedMotion, "reduced-motion emulation must be active").toBe(true);
  expect(result.offenders, "reduced-motion duration or iteration offenders").toEqual([]);
  expect(
    result.spatialAnimations.filter(({ animationName }) => animationName !== "none"),
    "spatial landing animations must stop",
  ).toEqual([]);
  expect(result.navUnderline).toEqual({
    duration: "0s",
    property: "none",
    transition: "none",
  });
});

test("reduced motion shows the hero chips without scrolling at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(localPageUrl("index.html"), { waitUntil: "load" });
  await settlePage(page);

  const chips = await page.evaluate(() => {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      throw new Error("this check needs reduced motion");
    }

    return [...document.querySelectorAll(".source-slip, .board-stamp")].map((chip) => {
      const style = getComputedStyle(chip);
      return { animationName: style.animationName, label: chip.textContent.trim(), opacity: style.opacity };
    });
  });

  expect(chips.length, "the hero must carry four chips").toBe(4);
  expect(
    chips.filter(({ opacity }) => opacity !== "1"),
    "the scroll gate must never hide a chip from a reduced-motion reader",
  ).toEqual([]);
  expect(
    chips.filter(({ animationName }) => animationName !== "none"),
    "reduced motion must leave the hero chips at rest",
  ).toEqual([]);
});

test("deterministic CSS source contracts", async () => {
  const cssFiles = ["landing.css", "legal.css", "styles.css", "tokens.css"];
  const sources = await Promise.all(
    cssFiles.map(async (file) => [file, await readFile(path.join(ROOT_DIR, file), "utf8")]),
  );

  for (const [file, source] of sources) {
    expect(
      source,
      `${file} must not use transition: all`,
    ).not.toMatch(/\btransition(?:-property)?\s*:[^;{}]*\ball\b/i);
  }

  const sharedStyles = sources.find(([file]) => file === "styles.css")[1];
  expect(sharedStyles, "html must use overflow-x: clip").toMatch(
    /(?:^|})\s*html\s*\{[^}]*\boverflow-x\s*:\s*clip\s*;/s,
  );
  expect(sharedStyles, "body must use overflow-x: clip").toMatch(
    /(?:^|})\s*body\s*\{[^}]*\boverflow-x\s*:\s*clip\s*;/s,
  );
});

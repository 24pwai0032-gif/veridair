import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SESSION } from "../playwright.config";

const PAGES: [path: string, heading: string | RegExp][] = [
  ["/overview", /./],
  ["/sensors", "Sensors"],
  ["/calibration", "Calibration"],
  ["/drift", "Drift"],
  ["/compliance", "Compliance"],
  ["/agent", "Agent"],
  ["/reports", "Reports"],
  ["/classifier", "Classifier lab"],
  ["/network", "Network"],
  ["/settings", "Settings"],
];

test.use({ storageState: SESSION });

async function settled(page: Page, heading: string | RegExp) {
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await expect(page.locator(".skeleton")).toHaveCount(0, { timeout: 15_000 });
}

for (const theme of ["dark", "light"]) {
  for (const [path, heading] of PAGES) {
    test(`${path} is accessible in ${theme}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((t) => localStorage.setItem("veridair.theme", t), theme);
      await page.goto(path);
      await settled(page, heading);
      const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-map").analyze();
      const found = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join("\n  ")}`);
      expect(found).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

test.describe("at 375 px", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });
  for (const [path, heading] of [...PAGES, ["/", /./], ["/status/demo", /./]] as typeof PAGES) {
    test(`${path} fits`, async ({ page }) => {
      await page.goto(path);
      await settled(page, heading);
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(extra).toBeLessThanOrEqual(0);
    });
  }
});

test("every page can be reached from the keyboard", async ({ page }) => {
  await page.goto("/overview");
  await settled(page, /./);
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText("Skip to content");
  for (const [keys, path] of [
    ["s", "/sensors"],
    ["c", "/calibration"],
    ["d", "/drift"],
    ["m", "/compliance"],
  ] as const) {
    await page.keyboard.press("g");
    await page.keyboard.press(keys);
    await expect(page).toHaveURL(new RegExp(path));
  }
  await page.keyboard.press("Control+k");
  await page.keyboard.type("classifier");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/classifier/);
});

test("the date range and standard stay in the link", async ({ page }) => {
  await page.goto("/overview?range=7d&standard=who_aqg_2021");
  await settled(page, /./);
  await page.getByRole("link", { name: "Sensors", exact: true }).click();
  await expect(page).toHaveURL(/range=7d/);
  await expect(page).toHaveURL(/standard=who_aqg_2021/);
});

type Watched = Window & { slowest?: number; notes?: string[] };
type Script = PerformanceEntry & { invoker: string; sourceURL: string };

// Run on its own (npm run speed): other tests on the same machine would slow it down. It starts once
// the 3D view has been drawn, because loading has its own budget (demo/budgets.mjs).
test("the app answers within 200 ms of a key or click", { tag: "@speed" }, async ({ page }) => {
  await page.goto("/overview");
  await settled(page, /./);
  await page.locator("[data-drawn]").waitFor({ timeout: 15_000 });
  await page.evaluate(() => {
    const w = window as Watched;
    w.slowest = 0;
    w.notes = [];
    const ms = Math.round;
    const name = (at: unknown) => {
      const target = at instanceof Element ? (at.closest("button, a") ?? at) : null;
      return (target?.getAttribute("aria-label") ?? target?.textContent ?? "").trim().slice(0, 30);
    };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[]) {
        w.slowest = Math.max(w.slowest!, e.duration);
        const [waited, worked] = [
          e.processingStart - e.startTime,
          e.processingEnd - e.processingStart,
        ];
        if (e.duration >= 120 && (e as { interactionId?: number }).interactionId)
          w.notes!.push(
            `${e.name} on “${name(e.target)}”: ${e.duration} ms, waited ${ms(waited)}, worked ${ms(worked)}`,
          );
      }
    }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    new PerformanceObserver((list) => {
      for (const frame of list.getEntries() as (PerformanceEntry & { scripts: Script[] })[])
        for (const s of frame.scripts.filter((x) => x.duration > 50))
          w.notes!.push(`script ${ms(s.duration)} ms: ${s.invoker} ${s.sourceURL}`);
    }).observe({ type: "long-animation-frame" });
  });
  await page.keyboard.press("Control+k");
  await page.keyboard.type("sens");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /theme|light|dark/i })
    .first()
    .click();
  await page.getByRole("link", { name: "Sensors", exact: true }).click();
  await settled(page, "Sensors");
  const { slowest, notes } = await page.evaluate(() => {
    const { slowest = 0, notes = [] } = window as Watched;
    return { slowest, notes };
  });
  console.log([`Slowest interaction: ${slowest} ms`, ...notes].join("\n  "));
  expect(slowest).toBeLessThan(200);
});

for (const width of [375, 1280]) {
  test(`sites can be picked in the 3D view from the keyboard, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/overview");
    await settled(page, /./);
    const below = () =>
      page.locator("dl").evaluate((tiles) => tiles.getBoundingClientRect().top + scrollY);
    const start = await below();
    for (const site of await page.locator("[data-place]").all()) {
      const name = (await site.getAttribute("aria-label"))!.split(":")[0]!;
      await site.press("Enter");
      await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
      expect(await below(), `${name} moves what is below`).toBe(start);
    }
  });
}

test("nothing moves when the visitor asks for reduced motion", async ({ browser }) => {
  const page = await browser.newPage({ reducedMotion: "reduce", storageState: SESSION });
  // The sky and the 3D view are drawn by scripts, so count the frames they ask for.
  await page.addInitScript(() => {
    const w = window as Window & { drawn?: number };
    const ask = requestAnimationFrame;
    w.drawn = 0;
    window.requestAnimationFrame = (draw) => {
      w.drawn!++;
      return ask(draw);
    };
  });
  await page.goto("/overview");
  await settled(page, /./);
  await page.locator("[data-drawn]").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1000);
  const frames = () => page.evaluate(() => (window as Window & { drawn?: number }).drawn!);
  const before = await frames();
  await page.waitForTimeout(1000);
  expect((await frames()) - before).toBeLessThanOrEqual(2);
  const moving = await page.evaluate(
    () =>
      document.getAnimations().filter((a) => Number(a.effect?.getTiming().duration) > 10).length,
  );
  expect(moving).toBe(0);
  await page.close();
});

test.describe("without an account", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a signed-out visitor is asked to sign in, then returned", async ({ page }) => {
    await page.goto("/drift");
    await expect(page).toHaveURL(/\/login\?next=%2Fdrift/);
  });

  test("the public page is open and says the data is simulated", async ({ page }) => {
    await page.goto("/status/demo");
    await expect(page.getByText("These are not real measurements")).toBeVisible();
    await expect(page.getByText("University campus").first()).toBeVisible();
  });
});

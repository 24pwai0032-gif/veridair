import { expect, test } from "@playwright/test";
import { SESSION } from "../playwright.config";

/** The page of the first sensor in the list. */
const SENSOR = "/sensors/first";
const PAGES = [
  "/",
  "/login",
  "/login?new=1",
  "/status/demo",
  "/world",
  "/overview",
  "/network",
  "/sensors",
  SENSOR,
  "/calibration",
  "/drift",
  "/compliance",
  "/agent",
  "/reports",
  "/classifier",
  "/settings",
];
/** Pages with the sites of the valley, which are a plain row without it. */
const SITES = ["/status/demo", "/world", "/overview", SENSOR];
/** Pages with a 3D view or a map of their own. */
const VIEWS = [
  "/world",
  "/network",
  "/sensors",
  "/calibration",
  "/drift",
  "/compliance",
  "/classifier",
];

/** How late the answers come, in ms: one after another, and then the last one first. */
const ORDERS = [(n: number) => 100 + 150 * n, (n: number) => Math.max(0, 900 - 150 * n)];

test.use({ storageState: SESSION });

// Chrome on Linux has no WebGL without a graphics card, and Lighthouse measures the pages that way.
test.beforeEach(({ page }) =>
  page.addInitScript(() => {
    const open = HTMLCanvasElement.prototype.getContext as (...all: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...all: unknown[]) {
      return `${all[0]}`.includes("webgl") ? null : open.apply(this, all);
    } as typeof HTMLCanvasElement.prototype.getContext;
  }),
);

for (const path of PAGES) {
  test(`without 3D, ${path} is complete and nothing on it jumps`, async ({ page }) => {
    test.slow(); // it loads the page four times
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Every step of loading gets painted when the answers come late.
    let [asked, late] = [0, ORDERS[0]!];
    await page.route(/\/v1\/|\/api\/world\/|air-quality-api/, async (route) => {
      await new Promise((done) => setTimeout(done, late(asked++)));
      await route.fallback();
    });
    let address: string = path;
    if (path === SENSOR) {
      await page.goto("/sensors");
      address = (await page.locator("main a[href*='/sensors/']").first().getAttribute("href"))!;
    }
    for (const [width, height, order] of [
      [1350, 940, 0],
      [1350, 940, 1],
      [390, 844, 0],
      [390, 844, 1],
    ] as const) {
      [asked, late] = [0, ORDERS[order]!];
      await page.setViewportSize({ width, height });
      await page.goto(address);
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0, { timeout: 15_000 });
      if (VIEWS.includes(path))
        await expect(page.getByText("can’t be shown here").first()).toBeVisible();
      if (SITES.includes(path)) {
        const site = page.locator("[data-place]").first();
        await expect(site.locator("span").last(), "a number alone says little").toBeVisible();
      }
      const jumped = await page.evaluate(
        () =>
          new Promise<number>((done) => {
            new PerformanceObserver((list) => {
              const all = list.getEntries() as (PerformanceEntry & { value: number })[];
              done(all.reduce((sum, { value }) => sum + value, 0));
            }).observe({ type: "layout-shift", buffered: true });
            setTimeout(() => done(0), 500); // there was none
          }),
      );
      const when = `at ${width} px, ${order ? "last" : "first"} answer first`;
      expect(jumped, when).toBeLessThan(0.05); // the budget of demo/budgets.mjs
    }
    expect(errors).toEqual([]);
  });
}

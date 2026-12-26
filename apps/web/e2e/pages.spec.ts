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

/** The valley behind every page, and the 3D view that some pages have of their own. */
const valley = (page: Page) => page.locator(".sky [data-drawn]");
const ownView = (page: Page) => page.locator("main [data-drawn]");
const VIEWS = ["/sensors", "/calibration", "/drift", "/compliance", "/classifier", "/network"];

/** Where the labels of a page's own 3D view stand. They move along with what they name. */
const labels = (page: Page) =>
  ownView(page)
    .locator("[data-tip][style*=opacity], .beam")
    .evaluateAll((all) =>
      all.map((one) => {
        const { x, y } = one.getBoundingClientRect();
        return `${Math.round(x)}, ${Math.round(y)}`;
      }),
    );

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

// The window shrinks while the page is open, which also finds whatever keeps its old width.
for (const [path, heading] of [...PAGES, ["/", /./], ["/status/demo", /./]] as typeof PAGES) {
  test(`${path} fits a laptop, a tablet and a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(path);
    await settled(page, heading);
    if (VIEWS.includes(path)) await ownView(page).waitFor({ timeout: 20_000 }); // for its labels
    for (const width of [1280, 1024, 820, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(extra, `at ${width} px`).toBeLessThanOrEqual(0);
    }
  });
}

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
  await valley(page).waitFor({ timeout: 15_000 });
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
  // Each click comes while the 3D view of the page before is still being made.
  for (const name of ["Sensors", "Compliance", "Drift", "Network", "Settings"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await settled(page, name);
  }
  const { slowest, notes } = await page.evaluate(() => {
    const { slowest = 0, notes = [] } = window as Watched;
    return { slowest, notes };
  });
  console.log([`Slowest interaction: ${slowest} ms`, ...notes].join("\n  "));
  expect(slowest).toBeLessThan(200);
});

for (const width of [375, 1280]) {
  test(`sites can be picked in the 3D view from the keyboard, at ${width} px`, async ({ page }) => {
    // One site always has the longest category name and note, whatever the demo's air is like now.
    await page.route(/\/v1\/sensors(\?|$)/, async (route) => {
      const response = await route.fetch();
      const sensors = await response.json();
      const longest = { category: "usg", category_value: 54.3, calibration_id: null };
      Object.assign(sensors[0], longest, { pollutant: "pm25", is_reference: false });
      await route.fulfill({ response, json: sensors });
    });
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/overview");
    await settled(page, "Unhealthy for Sensitive Groups");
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

test("a site keeps the focus of the keyboard while the valley appears", async ({ page }) => {
  await page.goto("/overview");
  const site = page.locator("[data-place]").nth(2);
  await site.focus();
  await valley(page).waitFor({ timeout: 15_000 });
  await expect(page.locator("[data-stands]").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(site).toHaveAttribute("aria-pressed", "true");
});

test("labels keep off the text of a page on every screen", async ({ page }) => {
  test.slow();
  await page.goto("/sensors");
  const sensor = await page.locator("main a[href*='/sensors/']").first().getAttribute("href");
  for (const path of ["/overview", "/status/demo", sensor!]) {
    await page.goto(path);
    await settled(page, /./);
    await valley(page).waitFor({ timeout: 15_000 });
    for (const [width, height] of [
      [360, 640],
      [390, 844],
      [768, 1024],
      [1280, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(1500); // the camera glides
      const over = await page.evaluate(() => {
        const shown = document.querySelectorAll(
          "[data-place][data-stands]:not([data-covered], [data-outside])",
        );
        const lines: DOMRect[] = [];
        for (const block of document.querySelectorAll("[data-clear=lines]")) {
          const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          const line = document.createRange();
          while (texts.nextNode()) {
            line.selectNode(texts.currentNode);
            lines.push(...line.getClientRects());
          }
        }
        const over = [...shown].filter((label) => {
          const a = label.getBoundingClientRect();
          return lines.some(
            (b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
          );
        });
        return over.map((label) => label.getAttribute("aria-label"));
      });
      expect(over, `${path} at ${width} px`).toEqual([]);
    }
  }
});

test("the sky fills a phone's window, with its address bar and without", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 788 });
  const browser = await page.context().newCDPSession(page);
  await page.goto("/sensors");
  const sensor = await page.locator("main a[href*='/sensors/']").first().getAttribute("href");
  for (const path of ["/overview", sensor!]) {
    await page.goto(path);
    await valley(page).waitFor({ timeout: 15_000 });
    const top = () =>
      page.evaluate(() => {
        const sky = document.querySelector(".sky > * > *")!;
        return { sky: sky.getBoundingClientRect().top, tall: sky.clientHeight };
      });
    const { tall } = await top();
    // The unit lvh counts the room under the bar. The window's own height doesn't.
    await browser.send("Emulation.setSmallViewportHeightDifferenceOverride", { difference: 56 });
    await expect.poll(async () => (await top()).tall).toBeGreaterThan(tall);
    await expect.poll(async () => (await top()).sky, { message: path }).toBeLessThanOrEqual(0);
  }
});

test("the 3D view stays filled while the window is resized", async ({ page }) => {
  await page.goto("/overview");
  const view = valley(page);
  await view.waitFor();
  const empty = await view.evaluate(async (box) => {
    const gl = box.querySelector("canvas")!.getContext("webgl2")!;
    let [checks, blank] = [0, 0];
    // This runs after the page has reacted to the new size, just before the frame is shown.
    const check = new ResizeObserver(() => {
      const [width, height] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      // A still view has nothing new to read until the first new size is drawn.
      if (++checks > 2 && !pixels.some(Boolean)) blank++;
    });
    check.observe(box);
    for (let i = 1; i <= 12; i++) {
      box.parentElement!.style.width = `${500 + i * 10}px`;
      await new Promise(requestAnimationFrame);
    }
    check.disconnect();
    return { blank, enough: checks > 8 };
  });
  expect(empty).toEqual({ blank: 0, enough: true });
});

for (const [path, heading] of PAGES.filter(([path]) => VIEWS.includes(path))) {
  test(`${path} draws its own 3D view and can be turned`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(path);
    await settled(page, heading);
    await ownView(page).waitFor({ timeout: 20_000 });
    const box = (await ownView(page).boundingBox())!;
    const [x, y] = [box.x + box.width * 0.6, box.y + box.height * 0.6];
    let before: string[] = [];
    const atRest = async () => {
      const last = before;
      before = await labels(page);
      return before.length > 0 && `${before}` === `${last}`;
    };
    await expect.poll(atRest, { intervals: [500], timeout: 15_000 }).toBe(true);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 120, y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => labels(page)).not.toEqual(before);
    expect(errors).toEqual([]);
  });
}

test("a click on a jar opens its sensor", async ({ page }) => {
  await page.goto("/sensors");
  await settled(page, "Sensors");
  await ownView(page).waitFor({ timeout: 20_000 });
  const name = "Market PM-03";
  const label = ownView(page).getByText(name);
  const [view, under] = [(await ownView(page).boundingBox())!, (await label.boundingBox())!];
  await page.waitForTimeout(2500); // until the jars have risen
  await page.mouse.move(under.x + under.width / 2, view.y + view.height * 0.55);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("a site on the map is flown to, and back", async ({ page }) => {
  await page.goto("/network");
  await settled(page, "Network");
  await ownView(page).waitFor({ timeout: 20_000 });
  const site = ownView(page).getByRole("button", { name: /^Ring road/ });
  await site.press("Enter");
  await expect(site).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "See the whole network" }).click();
  await expect(site).toHaveAttribute("aria-pressed", "false");
});

test("leaving before a 3D view is ready closes it without errors", async ({ page }) => {
  type Watched = Window & { view?: WebGL2RenderingContext };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Shaders that take a second to compile, as on a slow computer.
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const find = gl.getExtension as (name: string) => unknown;
    const ask = gl.getProgramParameter;
    const link = gl.linkProgram;
    const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
    const starts = new Map<WebGL2RenderingContext, number>();
    gl.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return name === "KHR_parallel_shader_compile" ? parallel : find.call(this, name);
    } as typeof gl.getExtension;
    gl.linkProgram = function (program) {
      // The valley stays when the page changes, so watch the view inside the page.
      if ((this.canvas as HTMLElement).closest?.("main")) (window as Watched).view = this;
      link.call(this, program);
    };
    gl.getProgramParameter = function (program, name) {
      if (name !== parallel.COMPLETION_STATUS_KHR) return ask.call(this, program, name);
      if (!starts.has(this)) starts.set(this, performance.now());
      return performance.now() - starts.get(this)! > 1000;
    };
  });
  await page.goto("/compliance");
  await page.waitForFunction(() => (window as Watched).view);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await settled(page, "Settings");
  await page.waitForFunction(() => (window as Watched).view!.isContextLost());
  expect(errors).toEqual([]);
});

test("sky and valley come back after the graphics driver restarts", async ({ page, browser }) => {
  await page.goto("/overview");
  const sky = page.locator('.sky canvas[style*="opacity: 1"]');
  await sky.evaluate((canvas) => (canvas.id = "first"));
  await valley(page).waitFor({ timeout: 15_000 });
  // Laptops often do this when they wake up. Linux can take 6 s to notice, Windows under 0.1 s.
  await (await browser.newBrowserCDPSession()).send("Browser.crashGpuProcess");
  await expect(page.locator("#first")).toHaveCount(0, { timeout: 20_000 });
  await sky.waitFor();
  const lost = () =>
    valley(page).evaluate((box) =>
      box.querySelector("canvas")!.getContext("webgl2")!.isContextLost(),
    );
  await expect.poll(lost, { timeout: 20_000 }).toBe(false);
});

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
  // Its jars never rest for anyone else.
  await page.goto("/sensors");
  await settled(page, "Sensors");
  await ownView(page).waitFor({ timeout: 15_000 });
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

test("an unknown page says so and leads back", async ({ page }) => {
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "This page doesn’t exist" })).toBeVisible();
  await page.getByRole("link", { name: "Go to the start" }).click();
  await expect(page).toHaveURL("/");
});

test("the valley is there even when the data can't be loaded", async ({ page }) => {
  await page.route(/\/v1\/(sensors|sites|overview)/, (route) => route.fulfill({ status: 500 }));
  await page.goto("/overview");
  await expect(page.getByRole("alert").first()).toBeVisible({ timeout: 15_000 });
  await valley(page).waitFor({ timeout: 15_000 });
});

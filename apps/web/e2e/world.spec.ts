import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import list from "../lib/world/cities.json" with { type: "json" };
import type { LiveSensor, PlaceAir, WorldNow } from "../lib/world/types";
import { SESSION } from "../playwright.config";

const HOUR = 3_600_000;
const DAY = 24;
type City = { id: number; name: string; lat: number; lon: number };
/** The cities that come with the app, in the order that the answers follow. */
const CITIES: City[] = list.map(([id, name, , lat, lon]) => ({ id, name, lat, lon }) as City);
const cityBy = (name: string) => CITIES.find((city) => city.name === name)!;
const [PESHAWAR, BERLIN, KARACHI] = ["Peshawar", "Berlin", "Karachi"].map(cityBy) as [
  City,
  City,
  City,
];
/** A town that isn't packed with the app, as the place search knows it. */
const TOWN = {
  id: 1164709,
  name: "Skardu",
  latitude: 35.29787,
  longitude: 75.63372,
  country_code: "PK",
  admin1: "Gilgit-Baltistan",
  feature_code: "PPLA2",
};

const sensor = (id: number, city: City, north: number, value: number): LiveSensor => ({
  id,
  name: `Sensor ${id}`,
  lat: city.lat + north / 111,
  lon: city.lon + (id % 3) * 0.03,
  km: Math.abs(north),
  official: false,
  network: "AirGradient",
  latest: value,
  measured_at: new Date().toISOString(),
  owner: "City Office",
  licence: "CC BY-SA 4.0",
  hours: Array.from({ length: 8 * DAY + 1 }, () => value),
});
const AROUND: [City, LiveSensor[]][] = [
  [
    PESHAWAR,
    [sensor(1, PESHAWAR, 1, 100), sensor(2, PESHAWAR, -4, 90), sensor(3, PESHAWAR, 7, 130)],
  ],
  [BERLIN, [{ ...sensor(4, BERLIN, 2, 12), official: true, network: "OpenAQ" }]],
];

function placeAir(url: URL): PlaceAir {
  const at = (name: string, city: number) =>
    Math.abs(Number(url.searchParams.get(name)) - city) < 0.02;
  const [, sensors = []] =
    AROUND.find(([city]) => at("lat", city.lat) && at("lon", city.lon)) ?? [];
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const start = new Date(now - (8 * DAY + 1) * HOUR).toISOString();
  return { at: new Date().toISOString(), start, sensors, found: sensors.length };
}
function worldNow(): WorldNow {
  const measured = new Map<City, [number, number, number]>([
    [PESHAWAR, [3, 0, 100]],
    [BERLIN, [9, 2, 12]],
    [KARACHI, [4, 0, 61]],
  ]);
  return {
    at: new Date().toISOString(),
    sensors: 16,
    official: 2,
    lights: [...measured].map(([city, now]) => [city.lon, city.lat, ...now]),
    cities: CITIES.map((city) => measured.get(city) ?? [0, 0, null]),
  };
}
/** The air model says 60 µg/m³ for every hour, and 33 for right now. */
function model(url: URL) {
  const places = url.searchParams.get("latitude")!.split(",");
  if (url.searchParams.has("current")) return places.map(() => ({ current: { pm2_5: 33 } }));
  const first = Math.floor(Date.now() / 1000 / 86_400 - 8) * 86_400;
  const time = Array.from({ length: 13 * DAY }, (_, i) => first + i * 3600);
  return {
    hourly: { time, pm2_5: time.map(() => 60) },
    timezone: "Asia/Karachi",
    utc_offset_seconds: 5 * 3600,
  };
}

/** Answers for everybody outside, so that no test depends on them. */
async function outside(page: Page) {
  const say = (answer: (url: URL) => unknown) => (route: Route) =>
    route.fulfill({
      json: answer(new URL(route.request().url())),
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  await page.route("**/api/world/now", say(worldNow));
  await page.route("**/api/world/place?*", say(placeAir));
  await page.route("https://air-quality-api.open-meteo.com/**", say(model));
  await page.route("https://geocoding-api.open-meteo.com/v1/search?*", (route) => {
    const name = new URL(route.request().url()).searchParams.get("name")!;
    const found = TOWN.name.toLowerCase().startsWith(name.toLowerCase());
    return say(() => ({ results: found ? [TOWN, { ...TOWN, id: 7 }] : undefined }))(route);
  });
  await page.route("https://geocoding-api.open-meteo.com/v1/get?*", (route) =>
    route.request().url().endsWith(`id=${TOWN.id}`)
      ? say(() => TOWN)(route)
      : route.fulfill({ status: 400, json: { error: true } }),
  );
  // Without these the land stays flat, except around Peshawar, which comes with the app.
  await page.route(/tiles\.(mapterhorn|openfreemap)\./, (route) => route.abort());
}

const title = (page: Page, name: string) =>
  expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
/** The page has its number, and everything around it. */
async function settled(page: Page, name: string) {
  await title(page, name);
  await expect(page.getByRole("status").filter({ hasText: `${name}: ` })).toHaveText(/\d/);
  await expect(page.locator("main .skeleton")).toHaveCount(0);
}
const search = (page: Page) => page.getByRole("combobox", { name: "Find any city or town" });
const table = (page: Page) => page.getByRole("table").last();
const globe = (page: Page) => page.locator("main [data-drawn]");
const land = (page: Page) => page.locator(".sky [data-drawn]");

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(({ page }) => outside(page));

test("the world starts in Peshawar and says what its number rests on", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await expect(page).toHaveTitle("Air in Peshawar, Pakistan · Veridair");
  const main = page.getByRole("main");
  await expect(main).toContainText("From the 3 nearest low-cost sensors and the air model");
  await expect(main).toContainText(/would read between \d+ and \d+, nine times out of ten/);
  await expect(main).toContainText(/We tested this in \d+ cities/);
  // The number is corrected, and both it and what it comes from are shown.
  const sure = page.locator("#sure");
  await expect(sure).toContainText(/3 low-cost sensors, as they read\s*100 µg/);
  await expect(sure).toContainText(/The air model, as it is\s*60 µg/);
  const [value, low, high] = await main.evaluate((e) => {
    const text = (e as HTMLElement).innerText;
    const [, value] = /Peshawar: (\d+) µg/.exec(text)!;
    const [, low, high] = /would read between (\d+) and (\d+)/.exec(text)!;
    return [value, low, high].map(Number) as [number, number, number];
  });
  expect(low).toBeLessThan(value);
  expect(value).toBeLessThan(high);
  expect(value).toBeLessThan(100); // cheap sensors read too high in dirty air
  await expect(page.getByRole("table").first().getByRole("row")).toHaveCount(13); // 12 days
});

for (const [name, size] of [
  ["a laptop", { width: 1280, height: 800 }],
  ["a phone", { width: 375, height: 812 }],
] as const) {
  test(`the world is accessible on ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize(size);
    await page.goto("/world");
    await settled(page, "Peshawar");
    await search(page).click(); // the list too
    await expect(page.getByRole("option", { name: /^Rawalpindi/ })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    const found = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join("\n  ")}`);
    expect(found).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("nothing on the screen jumps when the answers arrive", async ({ page }) => {
  await page.route(/\/api\/world\/|air-quality-api/, async (route) => {
    await new Promise((done) => setTimeout(done, 700));
    await route.fallback();
  });
  for (const [width, height] of [
    [1350, 940],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/world");
    await settled(page, "Peshawar");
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
    expect(jumped, `at ${width} px`).toBeLessThan(0.05); // the budget of demo/budgets.mjs
  }
});

test("any place can be found from the keyboard", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await search(page).focus();
  await page.keyboard.type("kar");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/world\/karachi-\d+$/);
  await settled(page, "Karachi");
  await expect(page.getByRole("main")).toContainText("Nobody near here shares live readings");

  // A small town comes from the place search, and only once although it is known twice.
  await search(page).focus();
  await page.keyboard.type("skar");
  await expect(page.getByRole("option", { name: "Skardu Gilgit-Baltistan, Pakistan" })).toHaveCount(
    1,
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/world\/skardu-1164709$/);
  await settled(page, "Skardu");
  await page.goBack();
  await settled(page, "Karachi");
  await page.goBack();
  await settled(page, "Peshawar");

  // Whoever is faster than the place search gets there too.
  await search(page).focus();
  await page.keyboard.type("skardu");
  await page.keyboard.press("Enter");
  await settled(page, "Skardu");

  await search(page).fill("qqqq");
  await expect(page.getByText("No place found for “qqqq”.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search(page)).toHaveAttribute("aria-expanded", "false");
});

test("a city can be found by its name in Urdu", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  // Enter comes before the names in other alphabets are there.
  await search(page).fill("کراچی");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/world\/karachi-\d+$/);
  await settled(page, "Karachi");
  await search(page).fill("پشا");
  await expect(page.getByRole("listbox").getByRole("option").first()).toHaveText(/^Peshawar/);
});

test("it finds the city nearest to the visitor", async ({ page, context }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  const locate = page.getByRole("button", { name: "Use my location" });
  await locate.click();
  await expect(page.getByText("Your browser didn’t share where you are.")).toBeVisible();
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 24.9, longitude: 67.1 });
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await locate.click();
  await settled(page, "Karachi");
  expect(asked.filter((url) => /67\.1\D|24\.9\D/.test(url))).toEqual([]); // it stays in the browser
});

test("an official monitor is shown as it reads", async ({ page }) => {
  await page.goto(`/world/berlin-${BERLIN.id}`);
  await settled(page, "Berlin");
  await expect(page.getByRole("main")).toContainText("Measured by the nearest official monitor");
  await expect(page.getByRole("status").filter({ hasText: "Berlin" })).toContainText("12 µg/m³");
});

test("cities can be filtered by country, and opened", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await expect(table(page).getByRole("row")).toHaveCount(4); // with the heading
  await page.getByLabel("Country").selectOption({ label: "Pakistan" });
  await expect(page.getByRole("heading", { name: "Cities in Pakistan" })).toBeVisible();
  await expect(table(page).getByRole("rowheader")).toContainText(["Peshawar", "Karachi"]);
  await page.getByRole("button", { name: "Cleanest" }).click();
  await expect(table(page).getByRole("rowheader")).toContainText(["Karachi", "Peshawar"]);
  await page.getByRole("button", { name: /^Not measured \(\d+\)/ }).click();
  await expect(table(page).getByRole("row", { name: /Lahore/ })).toContainText(
    /33.*nobody openly, an estimate/,
  );
  await table(page).getByRole("link", { name: "Lahore" }).click();
  await settled(page, "Lahore");
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test("a sensor on the list is shown on the land", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await land(page).waitFor({ timeout: 20_000 });
  const row = page.getByRole("listitem").getByRole("button", { name: /^Sensor 3/ });
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  const column = page.locator("[data-place='3']");
  await expect(column).toContainText("Sensor 3, 7 km away");
  await expect(column).toBeInViewport();
  await column.press("Enter");
  await expect(column).toHaveAttribute("aria-pressed", "false");
});

test("the keyboard reaches a sensor outside the picture", async ({ page }) => {
  const sensors = [1, -11, 11].map((north, i) => sensor(i + 1, PESHAWAR, north, 100));
  await page.route("**/api/world/place?*", (route) =>
    route.fulfill({ json: { ...placeAir(new URL(route.request().url())), sensors, found: 3 } }),
  );
  await page.goto("/world");
  await settled(page, "Peshawar");
  await land(page).waitFor({ timeout: 20_000 });
  const [south, north] = [page.locator("[data-place='2']"), page.locator("[data-place='3']")];
  await south.press("Enter");
  await expect(north, "the camera went to the other one").toHaveAttribute("data-outside");
  await expect(north).toHaveCSS("opacity", "0");
  await north.focus();
  await expect(north, "it waits at the edge").toHaveCSS("opacity", "1");
  await expect(north).toBeInViewport({ ratio: 1 });
  await north.press("Enter");
  await expect(north).toHaveAttribute("aria-pressed", "true");
  await expect(north, "the camera turns to it").not.toHaveAttribute("data-outside");
});

test("the globe turns to the place and knows the cities", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await globe(page).waitFor({ timeout: 20_000 });
  /** The mouse on the mark for the place, which moves along with the globe. */
  const point = async () => {
    const mark = page.locator("main [data-tip='place']");
    const [x, y] = await mark.evaluate((e) => {
      const { x, y } = e.getBoundingClientRect();
      return [x, y] as const;
    });
    await page.mouse.move(x + 1, y);
    await page.mouse.move(x, y);
  };
  const seen = (name: string) =>
    expect
      .poll(async () => {
        await point();
        return page.locator("[data-hint]").textContent();
      })
      .toContain(name);
  await seen("Peshawar, Pakistan");
  await search(page).fill("berlin");
  await page.keyboard.press("Enter");
  await settled(page, "Berlin");
  await seen("Berlin, Germany");
  await expect(page.locator("[data-hint]")).toContainText("2 official monitors");
});

// The land can be dragged, and lies behind everything else on the page.
test("the header and the footer stay above the land", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  const above = (name: string) =>
    page
      .getByRole("contentinfo")
      .getByRole("link", { name })
      .evaluate((link) => {
        link.scrollIntoView();
        const { left, top } = link.getClientRects()[0]!;
        return document.elementFromPoint(left + 3, top + 3) === link;
      });
  expect(await above("OpenStreetMap")).toBe(true);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login/);
});

test("labels keep off the text at every size", async ({ page }) => {
  await page.goto("/world");
  await settled(page, "Peshawar");
  await land(page).waitFor({ timeout: 20_000 });
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [820, 1180],
    [390, 844],
    [375, 667],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(1500); // the camera glides
    const seen = await page.evaluate(() => {
      const shown = [...document.querySelectorAll<HTMLElement>("[data-place]")].filter(
        (label) => !label.hasAttribute("data-covered") && !label.hasAttribute("data-outside"),
      );
      const parts = [...document.querySelectorAll("[data-clear]:not([data-clear=round])")];
      const over = shown.filter((label) => {
        const a = label.getBoundingClientRect();
        return parts.some((part) => {
          const b = part.getBoundingClientRect();
          return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        });
      });
      const wide = document.documentElement.scrollWidth - innerWidth;
      return { labels: shown.length, over: over.map((label) => label.textContent), wide };
    });
    expect(seen, `at ${width} px`).toMatchObject({ over: [], wide: 0 });
    expect(seen.labels, `at ${width} px`).toBeGreaterThan(0);
  }
});

test("it says what can't be reached, and works again after that", async ({ page }) => {
  const down = (route: Route) => route.fulfill({ status: 502, json: { detail: "Not now." } });
  await page.route("**/api/world/place?*", down);
  await page.goto("/world");
  await expect(page.getByRole("main")).toContainText(
    "This is an estimate by the air model, averaged over the last 24 hours. Not now.",
    { timeout: 15_000 },
  );
  await page.route("https://air-quality-api.open-meteo.com/**", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("alert").first()).toContainText("Neither the sensors nor the air", {
    timeout: 15_000,
  });
  await page.unroute("**/api/world/place?*", down);
  await page.getByRole("button", { name: "Try again" }).first().click();
  await expect(page.getByRole("main")).toContainText("From the 3 nearest low-cost sensors", {
    timeout: 15_000,
  });
});

test("links lead to a place, or say that there is none", async ({ page }) => {
  await page.goto("/world/lahore");
  await expect(page).toHaveURL(/\/world\/lahore-\d+$/);
  await settled(page, "Lahore");
  await page.goto("/world/nowhere-999999999");
  await title(page, "Unknown place");
  await page.goto(`/world/skardu-${TOWN.id}`);
  await settled(page, "Skardu");
  expect((await page.goto("/world/zzzz"))!.status()).toBe(404);
});

test("the start page finds a place too", async ({ page }) => {
  for (const [name, country, link] of [
    ["Karachi", "Pakistan", /\/world\/karachi-\d+$/],
    [TOWN.name, "Pakistan", /\/world\/skardu-1164709$/],
  ] as const) {
    await page.goto("/");
    await page.getByRole("heading", { name: /^The air of any place/ }).scrollIntoViewIfNeeded();
    await search(page).fill(name);
    await page.keyboard.press("Enter");
    await settled(page, name);
    await expect(page).toHaveURL(link);
    await expect(page).toHaveTitle(`Air in ${name}, ${country} · Veridair`);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }
  await page.reload(); // the link leads to the same place
  await settled(page, TOWN.name);
  await page.getByRole("link", { name: "World", exact: true }).click();
  await settled(page, "Peshawar");
  await expect(page).toHaveURL(/\/world$/);
  await page.goBack();
  await settled(page, TOWN.name);
  await page.goBack();
  await expect(page).toHaveURL("/");
});

test.describe("signed in", () => {
  test.use({ storageState: SESSION });

  test("the menu leads to the world, and the world back to the network", async ({ page }) => {
    await page.goto("/overview?range=7d");
    await page.getByRole("link", { name: "World", exact: true }).click();
    await expect(page).toHaveURL(/\/world$/);
    await settled(page, "Peshawar");
    await page.getByRole("link", { name: "Your network" }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.locator("[data-place]").first()).toBeAttached();
  });
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("the world stands still", async ({ page }) => {
    await page.goto("/world");
    await settled(page, "Peshawar");
    await land(page).waitFor({ timeout: 20_000 });
    await globe(page).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    const place = () =>
      page.locator("[data-place], [data-tip]").evaluateAll((all) =>
        all.map((one) => {
          const { x, y } = one.getBoundingClientRect();
          return `${x.toFixed(1)}, ${y.toFixed(1)}`;
        }),
      );
    const before = await place();
    await page.waitForTimeout(700);
    expect(await place()).toEqual(before);
  });
});

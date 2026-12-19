/** Screenshots of every page, for review: node demo/shots.mjs <folder> [page ...] */
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";

const [folder = "shots", ...only] = process.argv.slice(2);
const origin = process.env.BASE_URL ?? "http://localhost:3000";
const app = [
  "overview",
  "sensors",
  "sensor",
  "calibration",
  "drift",
  "compliance",
  "classifier",
  "network",
  "settings",
];
const pages = only.length ? only : ["landing", "login", "status", ...app];
const VIEWS = [
  { name: "dark", width: 1440, height: 900, theme: "dark" },
  { name: "light", width: 1440, height: 900, theme: "light" },
  { name: "phone", width: 375, height: 812, theme: "dark" },
];
await mkdir(folder, { recursive: true });
const browser = await chromium.launch({ channel: process.env.CHANNEL });
const visitor = await browser.newContext({ baseURL: origin });
await visitor.request.post("/v1/auth/login", {
  data: { email: "demo@example.com", password: process.env.DEMO_PASSWORD ?? "recorded" },
});
const storageState = await visitor.storageState();
for (const view of VIEWS) {
  const context = await browser.newContext({
    storageState,
    viewport: view,
    baseURL: origin,
    reducedMotion: "reduce",
  });
  await context.addInitScript((theme) => localStorage.setItem("veridair.theme", theme), view.theme);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`${view.name} ${page.url()}: ${error.message}`));
  page.on(
    "console",
    (m) => m.type() === "error" && console.log(`${view.name} ${page.url()}: ${m.text()}`),
  );
  for (const name of pages) {
    if (view.name === "light" && ["landing", "status"].includes(name)) continue;
    let path = { landing: "/", status: "/status/demo" }[name] ?? `/${name}`;
    if (name === "sensor") {
      await page.goto("/sensors");
      path = await page.locator('main a[href^="/sensors/"]').first().getAttribute("href");
    }
    await page.goto(path, { waitUntil: "load" });
    await page.waitForTimeout(name === "login" || name === "landing" ? 500 : 2500);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) console.log(`${view.name} ${name}: ${wide}px wider than the screen`);
    await page.screenshot({ path: `${folder}/${name}-${view.name}.png`, fullPage: true });
  }
  await context.close();
}
await browser.close();

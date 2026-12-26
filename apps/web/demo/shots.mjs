/** Screenshots of every page, for review: node demo/shots.mjs <folder> [page ...] */
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const [folder = "shots", ...only] = process.argv.slice(2);
const QUESTIONS = JSON.parse(await readFile(new URL("../lib/questions.json", import.meta.url)));
const origin = process.env.BASE_URL ?? "http://localhost:3000";
const app = [
  "overview",
  "sensors",
  "sensor",
  "calibration",
  "drift",
  "compliance",
  "agent",
  "answer",
  "reports",
  "classifier",
  "network",
  "settings",
];
// "world" only comes when it is asked for, because it shows live data from outside.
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
  page.on("response", (r) => r.status() >= 500 && console.log(`${r.status()} ${r.url()}`));
  for (const name of pages) {
    if (view.name === "light" && ["landing", "world", "status"].includes(name)) continue;
    let path = { landing: "/", status: "/status/demo" }[name] ?? `/${name}`;
    if (name === "sensor") {
      await page.goto("/sensors");
      path = await page.locator('main a[href^="/sensors/"]').first().getAttribute("href");
    }
    if (name === "answer") path = "/agent";
    await page.goto(path, { waitUntil: "load" });
    if (name === "answer") {
      await page.getByRole("button", { name: QUESTIONS[3], exact: true }).click();
      await page.getByText("Its highest hour was").waitFor();
    }
    if (["landing", "world", "login", "status", "overview", "sensor"].includes(name))
      await page.locator(".sky [data-drawn]").waitFor({ timeout: 40_000 }); // the valley
    if (name === "world") {
      await page.locator("#sure").waitFor({ timeout: 40_000 }); // live, so it takes a while
      await page.locator("main table").last().waitFor({ timeout: 60_000 });
    }
    await page.locator('.sky canvas[style*="opacity: 1"]').waitFor({ timeout: 20_000 });
    if (["sensors", "calibration", "drift", "compliance", "classifier", "network"].includes(name))
      await page.locator("main [data-drawn]").waitFor({ timeout: 20_000 }); // its own 3D view
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(800);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) console.log(`${view.name} ${name}: ${wide}px wider than the screen`);
    // A window as tall as the page, because a full-page shot draws sticky parts half way down.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: view.width, height: Math.max(height, view.height) });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${folder}/${name}-${view.name}.png` });
    await page.setViewportSize({ width: view.width, height: view.height });
  }
  await context.close();
}
await browser.close();

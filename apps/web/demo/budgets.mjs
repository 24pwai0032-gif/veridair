/** Measure Overview with Lighthouse, three times, and fail if the middle run misses a budget. */
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";

const origin = process.env.BASE_URL ?? "http://localhost:3000";
const login = await fetch(`${origin}/v1/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "demo@example.com", password: process.env.DEMO_PASSWORD }),
});
if (!login.ok) throw new Error(`Couldn't sign in: ${login.status}`);
const headers = JSON.stringify({ Cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "" });

/** npx is a script on Windows, so it needs a shell there, and a shell needs quotes. */
function run(args, env) {
  const shell = process.platform === "win32";
  return execFileSync("npx", shell ? args.map((a) => JSON.stringify(a)) : args, {
    env,
    shell,
    maxBuffer: 64e6,
  });
}

const runs = [1, 2, 3].map(() => {
  const args = [
    "--yes",
    "lighthouse@13.9.1",
    `${origin}/overview`,
    "--preset=desktop",
    "--only-categories=performance",
    "--output=json",
    "--quiet",
    "--chrome-flags=--headless=new --no-sandbox",
    `--extra-headers=${headers}`,
  ];
  const env = { ...process.env, CHROME_PATH: process.env.CHROME_PATH ?? chromium.executablePath() };
  const { audits } = JSON.parse(run(args, env));
  const scripts = audits["network-requests"].details.items.filter(
    (r) => r.resourceType === "Script" && r.url.includes("/_next/"),
  );
  for (const shift of audits["layout-shifts"]?.details?.items ?? [])
    console.log(
      `Moved by ${shift.score.toFixed(3)}: ${shift.node?.snippet} ${shift.node?.selector}`,
    );
  for (const task of audits["long-tasks"]?.details?.items ?? [])
    console.log(
      `Busy for ${Math.round(task.duration)} ms at ${Math.round(task.startTime)}: ${task.url}`,
    );
  console.log(
    `Blocking time in this run: ${Math.round(audits["total-blocking-time"].numericValue)} ms`,
  );
  return {
    "LCP, ms": audits["largest-contentful-paint"].numericValue,
    "Layout shift": audits["cumulative-layout-shift"].numericValue,
    "Blocking time, ms": audits["total-blocking-time"].numericValue,
    "All JavaScript, KB": scripts.reduce((sum, r) => sum + r.transferSize, 0) / 1024,
  };
});
const BUDGET = { "LCP, ms": 2000, "Layout shift": 0.05, "Blocking time, ms": 200 };
const middle = (name) => runs.map((r) => r[name]).sort((a, b) => a - b)[1];
const rows = Object.keys(runs[0]).map((name) => ({
  name,
  value: Number(middle(name).toFixed(3)),
  budget: BUDGET[name] ?? null,
}));
console.table(rows);
if (rows.some((r) => r.budget !== null && r.value > r.budget)) process.exitCode = 1;

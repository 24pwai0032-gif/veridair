import { defineConfig, devices } from "@playwright/test";

export const SESSION = "test-results/session.json";
const browser = { ...devices["Desktop Chrome"], channel: process.env.CHANNEL };

/** Runs against the real stack: start it and load the demo network first. */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 3 : 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: "session.setup.ts", use: browser },
    { name: "chromium", dependencies: ["setup"], use: browser },
  ],
});

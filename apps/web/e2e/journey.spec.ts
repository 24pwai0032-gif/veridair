import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { SESSION } from "../playwright.config";
import { networkCsv } from "./network";

test("a new user uploads data, calibrates a sensor and sees the chart", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await page.getByRole("link", { name: "Start with your data" }).click();
  await page.getByLabel("Your name").fill("Test person");
  await page.getByLabel("Network name").fill("Test yard");
  await page.getByLabel("Email").fill(`e2e-${Date.now()}-${test.info().retry}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/overview/);

  await page.getByRole("link", { name: "Network", exact: true }).click();
  await page.getByLabel("CSV file").setInputFiles({
    name: "yard.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(networkCsv(70)),
  });
  await page.getByRole("button", { name: "Upload" }).click();
  await page.getByRole("link", { name: "Calibrate a sensor" }).click({ timeout: 60_000 });

  await expect(page.getByLabel("Sensor", { exact: true })).toContainText("Yard PM");
  await page.getByRole("button", { name: "Calibrate", exact: true }).click();
  const progress = page.getByRole("progressbar", { name: "Progress" });
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "100", { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "Model card" })).toBeVisible();
  await expect(page.locator("main canvas").first()).toBeVisible();

  await page.getByRole("link", { name: "Sensors", exact: true }).click();
  await page
    .getByRole("link", { name: /Yard PM/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: "Yard PM" })).toBeVisible();
  await expect(page.locator("main canvas").first()).toBeVisible();
  await page.getByRole("button", { name: /table/i }).first().click();
  await expect(page.getByRole("table").first()).toContainText(/\d/);
});

test("a wrong file is explained", async ({ page }) => {
  await page.goto("/login?new=1&next=/network");
  await page.getByLabel("Your name").fill("Test person");
  await page.getByLabel("Network name").fill("Wrong file");
  await page.getByLabel("Email").fill(`bad-${Date.now()}-${test.info().retry}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/network/);
  await page.getByLabel("CSV file").setInputFiles({
    name: "bad.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("time,sensor,value\n2026-01-01,A,1"),
  });
  await page.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByText("Missing columns: timestamp")).toBeVisible({ timeout: 30_000 });
});

test.describe("in the demo network", () => {
  test.use({ storageState: SESSION });

  test("a report is made, opened and downloaded", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/reports");
    await page.getByLabel("Language").selectOption("ur");
    await page.getByRole("button", { name: "Make report" }).click();
    const link = page.getByRole("link", { name: "Download the PDF" });
    await expect(link).toBeVisible({ timeout: 60_000 });
    const download = page.waitForEvent("download");
    await link.click();
    const file = await readFile(await (await download).path());
    expect(file.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

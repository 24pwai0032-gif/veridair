import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import QUESTIONS from "../lib/questions.json" with { type: "json" };
import { SESSION } from "../playwright.config";

test.describe("the agent", () => {
  test.use({ storageState: SESSION });

  test("answers from the data, shows where it looked, and keeps the conversation", async ({
    page,
  }) => {
    await page.goto("/agent");
    await page.getByRole("button", { name: QUESTIONS[0], exact: true }).click();
    const main = page.getByRole("main");
    await expect(page.getByRole("heading", { name: "Which sensors drifted" })).toBeVisible();
    await expect(
      main.getByRole("listitem").filter({ hasText: /Ring road PM-02 on/ }),
    ).toBeVisible();
    await expect(page).toHaveURL(/thread=/);
    await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeVisible();

    const looked = page.getByRole("list", { name: "What was looked up" });
    await looked.getByRole("button").last().click();
    await expect(page.getByRole("region", { name: "What was found" })).toContainText("Ring road");
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join("\n")}`)).toEqual([]);

    await page.reload();
    await expect(page.getByRole("heading", { name: "Which sensors drifted" })).toBeVisible();
  });

  test("draws a chart for a question about one sensor", async ({ page }) => {
    await page.goto("/agent");
    await page.getByRole("button", { name: QUESTIONS[3], exact: true }).click();
    await expect(page.getByText(/Campus PM-01 averaged [\d.]+ µg/)).toBeVisible();
    await expect(page.locator("main canvas")).toBeVisible();
  });

  test("opens from Compliance with the question filled in", async ({ page }) => {
    await page.goto("/compliance?standard=who_aqg_2021");
    await page.getByRole("link", { name: "Explain" }).click();
    await expect(page.getByRole("textbox", { name: "Ask a question" })).toHaveValue(/WHO.*limit/);
  });
});

test.describe("advice on the public page", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("comes in four languages and names its source", async ({ page }) => {
    await page.goto("/status/demo");
    const advice = page.locator("section[aria-labelledby=advice]");
    await expect(advice.getByRole("heading", { name: "What to do" })).toBeVisible();
    await expect(advice.getByRole("listitem").first()).toBeVisible();
    await expect(advice.getByRole("link").first()).toHaveAttribute("href", /epa\.gov|airnow\.gov/);
    await advice.getByRole("button", { name: "اردو" }).click();
    await expect(advice).toHaveAttribute("dir", "rtl");
    await expect(advice).toContainText("غیر سرکاری ترجمہ");
    await advice.getByRole("combobox").selectOption("school");
    await expect(advice.getByRole("listitem").first()).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-map").analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join("\n")}`)).toEqual([]);
  });
});

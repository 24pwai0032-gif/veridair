import { expect, test as setup } from "@playwright/test";
import { SESSION } from "../playwright.config";

/** Signs in once. The API allows ten attempts a minute, fewer than there are tests. */
setup("sign in to the demo network", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("demo@example.com");
  await page.getByLabel("Password").fill(process.env.DEMO_PASSWORD ?? "recorded");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/overview/);
  await page.context().storageState({ path: SESSION });
});

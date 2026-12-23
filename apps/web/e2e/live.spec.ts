import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Schemas } from "../lib/api/client";
import { SESSION } from "../playwright.config";

test.use({ storageState: SESSION });

const JOB = "00000000-0000-4000-8000-000000000001";
const sensor = (
  location_id: number,
  name: string,
  more: Partial<Schemas["FoundSensor"]> = {},
): Schemas["FoundSensor"] => ({
  location_id,
  name,
  source: "AirGradient",
  lat: 31.55,
  lon: 74.34,
  distance_km: location_id / 10,
  is_reference: false,
  pm25: 84.2,
  measured_at: new Date(Date.now() - 12 * 60_000).toISOString(),
  linked: false,
  ...more,
});

// The open map's answers are made up here, so this test asks nothing of a service outside.
test("live sensors in a city can be found and added", async ({ page }) => {
  const nearby: Schemas["NearbyOut"] = {
    place: "Lahore, Pakistan",
    lat: 31.55,
    lon: 74.34,
    timezone: "Asia/Karachi",
    total: 3,
    sensors: [
      sensor(11, "City library"),
      sensor(12, "Mall Road monitor", { is_reference: true }),
      sensor(13, "Old town school", { linked: true }),
    ],
  };
  const done: Schemas["JobOut"] = {
    id: JOB,
    kind: "ingest_airgradient",
    status: "succeeded",
    progress: 1,
    created_at: new Date().toISOString(),
  };
  let asked: unknown;
  await page.route("**/v1/connectors/airgradient/nearby?*", (route) =>
    route.fulfill({ json: nearby }),
  );
  await page.route("**/v1/connectors/airgradient", (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: { job_id: JOB } });
  });
  await page.route(`**/v1/jobs/${JOB}/events`, (route) =>
    route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify(done)}\n\n` }),
  );

  await page.goto("/network");
  await page.getByLabel("City or place").fill("Lahore");
  await page.getByLabel("Within").selectOption("10");
  await page.getByRole("button", { name: "Find sensors" }).click();
  await expect(page.getByText("3 sensors within 10 km of Lahore, Pakistan")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Mall Road.*Official monitor/ })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: /Old town school.*Added/ })).toBeDisabled();
  const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-map").analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  await page.getByRole("button", { name: "Choose all" }).click();
  await page.getByRole("button", { name: "Add 2 sensors" }).click();
  await expect(page.getByRole("link", { name: "See the air now" })).toBeVisible();
  expect(asked).toEqual({ location_ids: [11, 12], timezone: "Asia/Karachi", days: 90 });
});

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { heightAt, unpack } from "../components/world/land";
import { hazeOf, tallOf } from "../components/world/scene";
import { SKY } from "../components/sky/shader";
import { type Screen, settingOf } from "../components/world/views";
import { answer } from "../demo/recording.mjs";
import { ApiError, parseEvents, unwrap } from "./api/client";
import { asMessages, begin, blocks, reduce, type ChatEvent } from "./chat";
import { eachOnce, LAND, withLinks, WORLD } from "./credits";
import { cutOff } from "./cut-off";
import { explainDrift } from "./drift";
import { ago, dateFormat, day, number, plural, roundUp, score, shortName, steps } from "./format";
import { stack, tether } from "./labels";
import { newestLive } from "./live";
import { readStatus } from "./public-status";
import { whenMoved, type Sensor } from "./queries";
import { months, periodName } from "./reports";
import { safePath } from "./safe-path";
import { resolveRange } from "./scope";
import { linePath } from "./svg";

const NOW = Date.parse("2026-12-19T10:02:30Z");
const range = (query: string) => resolveRange(new URLSearchParams(query), NOW);

const SCREENS: Screen[] = ["phone", "tablet", "laptop", "wide"];

describe("resolveRange", () => {
  it("rounds a range that ends now, so the same view reuses its cached answer", () => {
    expect(range("range=7d")).toMatchObject({
      from: "2026-12-12T10:05:00.000Z",
      to: "2026-12-19T10:05:00.000Z",
    });
  });
  it("includes the whole last day of a chosen range", () => {
    expect(range("from=2026-02-27&to=2026-02-28")).toMatchObject({
      from: "2026-02-27T00:00:00.000Z",
      to: "2026-03-01T00:00:00.000Z",
      preset: null,
    });
  });
  it.each(["range=toString", "from=2026-03-02&to=2026-03-01", "from=x&to=y", ""])(
    "falls back to 30 days for %j",
    (query) => expect(range(query).preset).toBe("30d"),
  );
});

describe("whenMoved", () => {
  const key = (sensor: string, query: string) => {
    const { from, to } = range(query);
    return ["days", sensor, "who", { from, to }];
  };
  const later = resolveRange(new URLSearchParams("range=7d"), NOW + 900_000);
  const now = whenMoved(["days", "a", "who", { from: later.from, to: later.to }]);

  it("keeps the old answer while the same range moves on", () => {
    expect(now("old", { queryKey: key("a", "range=7d") })).toBe("old");
  });
  it("starts afresh for another range, another sensor or a first look", () => {
    expect(now("old", { queryKey: key("a", "range=30d") })).toBeUndefined();
    expect(now("old", { queryKey: key("b", "range=7d") })).toBeUndefined();
    expect(now("old")).toBeUndefined();
  });
});

describe("live readings", () => {
  const sensor = (feed: string | null, ts: string | null, status = "active") =>
    ({ feed, status, latest: ts && { ts } }) as Sensor;
  it("counts only sensors that are fed and in use", () => {
    const network = [
      sensor("airgradient", "2026-12-19T09:45:00Z"),
      sensor("openaq", "2026-12-19T09:00:00Z"),
      sensor("airgradient", "2026-12-19T10:00:00Z", "paused"),
      sensor("airgradient", null),
      sensor(null, "2026-12-19T10:02:00Z"),
    ];
    expect(newestLive(network)).toBe(Date.parse("2026-12-19T09:45:00Z"));
    expect(newestLive([sensor(null, "2026-12-19T10:02:00Z")])).toBeNull();
    expect(newestLive()).toBeNull();
  });
  it("finds the worst site of a public page, and no newest reading in a recording", () => {
    const site = (name: string, category: string | null, updated_at: string | null) => ({
      name,
      category,
      updated_at,
    });
    const status = {
      standard: "epa",
      worst: "Road",
      live: true,
      sites: [
        site("Park", "good", "2026-12-19T09:45:00Z"),
        site("Road", "bad", "2026-12-19T09:30:00Z"),
        site("Roof", null, null),
      ],
    } as Parameters<typeof readStatus>[0];
    const standards = [
      { code: "epa", categories: [{ code: "good" }, { code: "bad" }] },
    ] as Parameters<typeof readStatus>[1];
    const seen = readStatus(status, standards);
    expect(seen.worst?.name).toBe("Road");
    expect(seen.newest).toBe(Date.parse("2026-12-19T09:45:00Z"));
    expect(readStatus({ ...status, live: false }, standards).newest).toBeNull();
    expect(readStatus({ ...status, worst: null, sites: [] }, []).worst).toBeUndefined();
  });
});

describe("labels in the 3D view", () => {
  const box = (x: number, y: number, width = 100, height = 36) => ({ x, y, width, height });
  const covers = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 && a.y - a.height < b.y && b.y - b.height < a.y;

  it("moves only the ones that would cover another, and only up", () => {
    const boxes = [box(100, 200), box(120, 190), box(130, 195), box(400, 200)];
    const lower = stack(boxes, []);
    expect([lower[0], lower[3]]).toEqual([200, 200]);
    const placed = boxes.map((b, i) => ({ ...b, y: lower[i]! }));
    placed.forEach((a, i) => {
      expect(a.y).toBeLessThanOrEqual(boxes[i]!.y);
      placed.slice(i + 1).forEach((b) => expect(covers(a, b)).toBe(false));
    });
  });
  it("keeps two level labels in their order while the view sways", () => {
    const order: number[] = [];
    stack([box(100, 200), box(110, 198)], order);
    expect(stack([box(100, 198), box(110, 204)], order)[0]).toBe(198);
    expect(stack([box(100, 180), box(110, 220)], order)[1]).toBe(220); // now it is clearly lower
  });
  it("ties a raised label to its column, or to the label under it", () => {
    const boxes = [box(100, 200), box(100, 198), box(180, 199)];
    const lows = stack(boxes, []);
    const placed = boxes.map((b, i) => ({ ...b, low: lows[i]! }));
    // The first stays on its column. The second is highest: its line passes the third, down to the
    // first. The third reaches its own column.
    expect(placed.map((one) => tether(one, placed))).toEqual([0, 42, 38]);
  });
});

describe("credits", () => {
  it("names every owner once", () => {
    const own = "City Office, via AirGradient";
    expect(eachOnce([own, `AirNow, via OpenAQ and AirGradient; ${own}`, null])).toEqual([
      own,
      "AirNow, via OpenAQ and AirGradient",
    ]);
  });
  it("links sources and Creative Commons licences, and nothing else", () => {
    expect(withLinks("AirNow, via OpenAQ")).toEqual([
      { text: "AirNow, via ", page: undefined },
      { text: "OpenAQ", page: "https://openaq.org" },
    ]);
    expect(withLinks("US Public Domain; CC BY-SA 4.0").at(-1)).toEqual({
      text: "CC BY-SA 4.0",
      page: "https://creativecommons.org/licenses/by-sa/4.0/",
    });
  });
  it("links everybody whose data the page about the world shows", () => {
    const linked = withLinks(WORLD).flatMap((part) => (part.page ? [part.text] : []));
    expect(linked).toEqual([
      "AirGradient",
      "CC BY-SA 4.0",
      "OpenAQ",
      "Sensor.Community",
      "Copernicus",
      "Open-Meteo",
      "CC BY 4.0",
      "GeoNames",
      "CC BY 4.0",
      "Natural Earth",
      "Mapterhorn",
    ]);
  });
});

describe("the valley behind the pages", () => {
  const file = new URL("../components/world/land/peshawar.bin", import.meta.url);
  const land = unpack(gunzipSync(readFileSync(file)));
  const height = (lat: number, lon: number) =>
    heightAt(
      land,
      (lon - land.west) / (land.east - land.west),
      (land.north - lat) / (land.north - land.south),
    );

  it("has the real hills of Peshawar", () => {
    expect(height(34.008, 71.578)).toBeGreaterThan(300); // Peshawar lies about 340 m up
    expect(height(34.008, 71.578)).toBeLessThan(400);
    expect(land.heights.reduce((a, b) => Math.max(a, b))).toBeGreaterThan(1200); // the hills of Khyber
    expect(land.water).toContain(1);
    expect(land.streets.length).toBeGreaterThan(100);
  });
  it("names whose land it is", () => {
    const linked = withLinks(LAND).flatMap((part) => (part.page ? [part.text] : []));
    expect(linked).toEqual([
      "Terrain Tiles",
      "Mapterhorn",
      "OpenFreeMap",
      "OpenMapTiles",
      "OpenStreetMap",
    ]);
  });
  it("gives an unknown value a lower column than any other", () => {
    expect(tallOf(null, 50)).toBeLessThan(tallOf(0, 50));
    expect(tallOf(50, 50)).toBe(1);
    expect(tallOf(5, 5)).toBeLessThan(0.2); // clean air stays low, also at the worst site
    expect(hazeOf(null)).toBeLessThan(hazeOf(35));
    expect(hazeOf(500)).toBe(1);
  });
  it("lights up the sites only where the valley is part of the page", () => {
    const glow = (path: string) => SCREENS.map((screen) => settingOf(path, screen).view.glow);
    for (const path of ["/sensors", "/calibration", "/network", "/agent", "/reports", "/settings"])
      expect(glow(path), path).toEqual([0, 0, 0, 0]);
    for (const path of ["/overview", "/sensors/1"]) expect(glow(path), path).toEqual([1, 1, 1, 1]);
    expect(settingOf("/sensors/1", "wide")).toMatchObject({ follow: true, main: true });
    expect(settingOf("/login", "wide").bare).toBe(true);
  });
  it("keeps the horizon where the painted sky still reaches the top of the window", () => {
    for (const path of [
      "/",
      "/login",
      "/status/demo",
      "/world",
      "/overview",
      "/sensors",
      "/sensors/1",
    ])
      for (const screen of SCREENS)
        expect(settingOf(path, screen).view.horizon, path).toBeLessThanOrEqual(SKY.horizon);
  });
  it("keeps the sites clear of the menu on a tablet", () => {
    for (const path of ["/overview", "/sensors/1"]) {
      const { x, room } = settingOf(path, "tablet").view;
      expect(x - room / 2, path).toBeGreaterThan(208 / 768); // the menu on the smallest one
      expect(x + room / 2, path).toBeLessThan(1);
    }
    // Pages without the menu use the whole width.
    for (const path of ["/", "/status/demo", "/login", "/missing"])
      expect(settingOf(path, "tablet"), path).toEqual(settingOf(path, "phone"));
  });
});

describe("safePath", () => {
  it.each([
    ["/sensors?range=7d", "/sensors?range=7d"],
    ["//evil.example", "/overview"],
    ["/\\evil.example", "/overview"],
    ["/\t/evil.example", "/overview"],
    ["https://evil.example", "/overview"],
    ["javascript:alert(1)", "/overview"],
    [null, "/overview"],
  ])("%j goes to %s", (next, path) => expect(safePath(next)).toBe(path));
});

describe("parseEvents", () => {
  it("joins events split across packets and skips heartbeats", async () => {
    const packets = ['data: {"a"', ":1}\n\n: ping\n\nevent: end\ndata: µ", "\n\ndata: cut off"];
    const bytes = packets.map((p) => new TextEncoder().encode(p));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const packet of bytes) controller.enqueue(packet);
        controller.close();
      },
    });
    const events = [];
    for await (const event of parseEvents(body)) events.push(event);
    expect(events).toEqual([
      { event: "message", data: '{"a":1}' },
      { event: "end", data: "µ" },
    ]);
  });
});

describe("unwrap", () => {
  const reply = (status: number, error: unknown) =>
    unwrap(Promise.resolve({ error, response: new Response(null, { status }) }));
  it("names the field that was wrong", async () => {
    const problem = { title: "Invalid", errors: [{ field: "lat", message: "must be under 90" }] };
    await expect(reply(422, problem)).rejects.toThrow("lat: must be under 90");
  });
  it("keeps the status, and explains a lost connection", async () => {
    await expect(reply(404, { detail: "No such sensor" })).rejects.toMatchObject({ status: 404 });
    const lost = unwrap(Promise.reject(new TypeError("fetch failed")));
    await expect(lost).rejects.toBeInstanceOf(ApiError);
    await expect(lost).rejects.toThrow("Can't reach the server");
  });
});

describe("explainDrift", () => {
  const explain = (details: object) =>
    explainDrift({ kind: "error_drift", details } as Parameters<typeof explainDrift>[0]);
  it("blames the sensor only when it is off in one direction", () => {
    expect(explain({ bias: -5, reference_mean: 20 })).toContain(
      "When this was raised, it read about 25% too low",
    );
    expect(explain({ bias: 5, reference_mean: 20 })).toContain("25% too high");
    expect(explain({ bias: -1, reference_mean: 20 })).toContain("not in one direction");
    expect(explain({ bias: null, reference_mean: null })).toContain("well above");
  });
});

describe("format", () => {
  it("shows every score with two decimals", () => {
    expect([0.7, 0.056, 1, null].map(score)).toEqual(["0.70", "0.06", "1.00", "–"]);
  });
  it("rounds to what a sensor can support", () => {
    expect([0.1234, 9.876, 41.25, 1234.5, null, NaN].map(number)).toEqual([
      "0.12",
      "9.88",
      "41.3",
      "1,235",
      "–",
      "–",
    ]);
  });
  it("names dates", () => {
    expect(day("2026-12-19T10:00:00Z")).toBe("19 Dec 2026");
    for (const zone of ["America/Los_Angeles", "Asia/Karachi"]) {
      vi.stubEnv("TZ", zone);
      expect(dateFormat({ weekday: "long", day: "numeric" })("2026-12-19")).toBe("Saturday 19");
    }
    vi.unstubAllEnvs();
  });
  it("describes ages and counts", () => {
    expect(ago("2026-12-19T10:02:20Z", NOW)).toBe("just now");
    expect(ago("2026-12-19T07:02:30Z", NOW)).toBe("3 h ago");
    expect(ago("2026-12-09T10:02:30Z", NOW)).toBe("10 days ago");
    expect([plural(1, "day"), plural(2, "day")]).toEqual(["1 day", "2 days"]);
  });
});

it("linePath breaks where a value is missing", () => {
  const same = (n: number) => n;
  expect(linePath([1, 2, null, 4, undefined, 6], same, same)).toBe(
    "M0.0 1.0L1.0 2.0M3.0 4.0M5.0 6.0",
  );
});

describe("cutOff", () => {
  const series = (...values: [number | null, number?][]) => ({
    points: values.map(([value, flag = 0], i) => ({ t: `h${i}`, value, flag })),
  });
  it("cuts a lone fault far above the rest", () => {
    const cut = cutOff(series([40], [1900, 2], [60], [50]), []);
    expect(cut).toEqual({ top: 80, tall: new Set(["h1"]) });
  });
  it("keeps a pollution episode, which lasts for hours", () => {
    expect(cutOff(series([40], [900, 2], [950, 2], [50]), [])).toBeNull();
  });
  it("leaves room for the other lines and their ranges", () => {
    const calibrated = { points: [{ t: "h0", value: 300, lo: 250, hi: 350, flag: 0 }] };
    expect(cutOff(series([40], [420, 2], [50]), [calibrated])).toBeNull();
    expect(cutOff(undefined, [])).toBeNull();
  });
});

describe("short labels and axes", () => {
  it("drops the bracketed part of a standard's name", () => {
    expect(shortName("US EPA AQI (2024 PM2.5 update)")).toBe("US EPA AQI");
  });
  it("ends an axis on a round number", () => {
    expect([0, 0.07, 14.2, 66, 101, 999].map(roundUp)).toEqual([1, 0.08, 15, 80, 120, 1000]);
  });
  it("marks an axis at round steps, and not too many", () => {
    expect(steps(100)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(steps(143)).toEqual([0, 50, 100]);
    expect(steps(17)).toEqual([0, 5, 10, 15]);
    for (const end of [0.7, 3, 26, 51, 99, 101, 249, 1080])
      expect(steps(end).length).toBeLessThanOrEqual(6);
  });
});

describe("an answer as it arrives", () => {
  const step = {
    id: "1",
    name: "list_sensors",
    arguments: {},
    ok: true,
    summary: "Listed 2",
    ms: 5,
  };
  const events: ChatEvent[] = [
    { type: "tool_start", id: "1", name: "list_sensors", arguments: {} },
    { type: "tool_end", ...step },
    { type: "text", text: "You have " },
    { type: "text", text: "2 sensors." },
    { type: "withheld", numbers: ["250"] },
  ];
  const live = events.reduce(reduce, begin("How many?", []));

  it("adds up steps, text and withheld sentences", () => {
    expect(live).toMatchObject({ text: "You have 2 sensors.", withheld: 1, state: "running" });
    expect(live.steps).toEqual([{ type: "tool_end", ...step }]);
    expect(reduce(live, { type: "done" }).state).toBe("done");
  });
  it("stays on screen when it was stopped", () => {
    const kept = asMessages(
      reduce(live, { type: "tool_start", id: "2", name: "x", arguments: {} }),
    );
    expect(kept.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(kept[1]!.steps).toHaveLength(1);
    expect(asMessages({ ...live, before: kept })).toHaveLength(4);
  });
  it("turns dashes into a list and nothing else into markup", () => {
    expect(blocks("Two drifted:\n- A, -3\n- B\n\n<b>Check</b> them.")).toEqual([
      { kind: "text", text: "Two drifted:" },
      { kind: "list", items: ["A, -3", "B"] },
      { kind: "text", text: "<b>Check</b> them." },
    ]);
  });
});

describe("report periods", () => {
  const now = new Date("2026-03-10T08:00:00Z");
  it("offers whole months, and this one up to today", () => {
    const [current, last] = months(now);
    expect(current).toEqual({
      start: "2026-03-01",
      end: "2026-03-10",
      label: "March 2026, so far",
    });
    expect(last).toEqual({ start: "2026-02-01", end: "2026-02-28", label: "February 2026" });
  });
  it("names a whole month and spells out anything else", () => {
    expect(periodName("2026-02-01", "2026-02-28")).toBe("February 2026");
    expect(periodName("2026-02-01", "2026-02-27")).toBe("2026-02-01 to 2026-02-27");
  });
});

describe("the recorded demo", () => {
  const ask = (path: string, init?: RequestInit) =>
    answer(new Request(`http://localhost${path}`, init));
  const post = (path: string, body = {}) =>
    ask(path, { method: "POST", body: JSON.stringify(body) });

  it("moves its dates up to today, and says that the data is simulated", async () => {
    const status = await (await ask("/v1/public/demo/status")).json();
    expect(status.data_notice).toMatch(/^Simulated data/);
    const age = Date.now() - Date.parse(status.sites[0].updated_at);
    expect(age).toBeLessThan(2 * 86_400_000);
  });
  it("answers for any dates that cover the same number of days", async () => {
    const week = (from: string, to: string) =>
      ask(`/v1/compliance?standard=who_aqg_2021&from=${from}&to=${to}`).then((r) => r.text());
    const answers = await Promise.all([
      week("2026-01-01T00:00:00Z", "2026-01-08T00:00:00Z"),
      week("2027-05-01T10:05:00Z", "2027-05-08T10:05:00Z"),
    ]);
    expect(answers[0]).toContain("site");
    expect(answers[0]).toBe(answers[1]);
  });
  it("lets anyone look, and nobody change anything", async () => {
    expect((await post("/v1/auth/login")).status).toBe(200);
    expect((await post("/v1/auth/register")).status).toBe(503);
    expect((await ask("/v1/sensors/1", { method: "DELETE" })).status).toBe(503);
    expect((await ask("/v1/nothing")).status).toBe(404);
  });
  it("answers a suggested question step by step, and no other", async () => {
    const response = await post("/v1/agent/chat", { message: "How accurate is Campus PM-01?" });
    const events = [];
    for await (const { event } of parseEvents(response.body!)) events.push(event);
    expect([events[0], events.at(-1)]).toEqual(["thread", "done"]);
    expect((await post("/v1/agent/chat", { message: "Hello" })).status).toBe(503);
  });
});

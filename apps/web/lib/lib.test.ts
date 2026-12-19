import { describe, expect, it } from "vitest";
import { ApiError, parseEvents, unwrap } from "./api/client";
import { cutOff } from "./cut-off";
import { explainDrift } from "./drift";
import { ago, number, plural, roundUp, shortName } from "./format";
import { safePath } from "./safe-path";
import { resolveRange } from "./scope";
import { linePath } from "./svg";

const NOW = Date.parse("2026-12-19T10:02:30Z");
const range = (query: string) => resolveRange(new URLSearchParams(query), NOW);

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
    expect(explain({ bias: -5, reference_mean: 20 })).toContain("25% too low");
    expect(explain({ bias: 5, reference_mean: 20 })).toContain("25% too high");
    expect(explain({ bias: -1, reference_mean: 20 })).toContain("not in one direction");
    expect(explain({ bias: null, reference_mean: null })).toContain("well above");
  });
});

describe("format", () => {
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
});

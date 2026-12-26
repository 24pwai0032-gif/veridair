import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  averageOf,
  DAY,
  daysAround,
  HOUR,
  judgeTime,
  lastDay,
  type Modelled,
  rough,
  spreadOut,
} from "./air";
import { CATEGORIES, categoryOf, WHO } from "./bands";
import cases from "./evidence.cases.json";
import { kmAround, kmBetween } from "./geo";
import { judge, type Kind, regionOf, testOf, testsLike, widthOf } from "./judge";
import {
  bigNear,
  CITIES,
  cityOf,
  countryName,
  FIRST,
  findCities,
  idIn,
  inOtherLetters,
  linkTo,
  nearestCity,
  otherNames,
} from "./places";
import { languagesOf, longEnough } from "./queries";
import { gather, hourly, insteadOf, inTurn, keep, placeAir, respond, Trouble } from "./server";
import { sunOver } from "./sun";
import type { LiveSensor, PlaceAir } from "./types";
import { basisOf, distance, inTests, shorten, testedWhere } from "./words";

const PESHAWAR = { lat: 34.01, lon: 71.58 };
const NOW = Date.parse("2026-12-25T14:20:00Z");
const HOUR_NOW = Date.parse("2026-12-25T14:00:00Z");

describe("judge", () => {
  it("agrees with evidence.py on all its examples", () => {
    expect(cases.length).toBe(96);
    for (const { kind, lat, lon, result, ...evidence } of cases) {
      const range = judge(kind as Kind, { lat, lon }, evidence);
      for (const key of ["low", "value", "high"] as const)
        expect(range[key], `${kind} at ${lat}, ${lon}`).toBeCloseTo(result[key], 6);
    }
  });
  it("shows an official value as it is", () => {
    expect(judge("monitors", PESHAWAR, { monitors: 17.3 }).value).toBe(17.3);
  });
  it("has a test for every number, and says where it was made", () => {
    expect(testOf("both", PESHAWAR, { sensors: 20 }).region).toBe("South Asia");
    expect(testOf("both", PESHAWAR, { sensors: 150 }).region).toBe("Dirty air");
    expect(testOf("both", { lat: -1.3, lon: 36.8 }, { sensors: 20 }).region).toBe("Elsewhere");
    for (const kind of ["monitors", "both", "sensors", "model"] as const) {
      const { within } = testOf(kind, PESHAWAR, { monitors: 9, sensors: 9, model: 9 });
      expect(within).toBeGreaterThan(0.85);
    }
  });
  it("is surer of official monitors than of the air model", () => {
    for (const spot of [PESHAWAR, { lat: 52.5, lon: 13.4 }, { lat: -1.3, lon: 36.8 }])
      expect(widthOf("monitors", spot)).toBeLessThan(widthOf("model", spot));
  });
  it("finds regions the way evidence.py does", () => {
    expect(regionOf(PESHAWAR)).toBe("South Asia");
    expect(regionOf({ lat: 22.62, lon: 120.31 })).toBe("East Asia");
    expect(regionOf({ lat: 30.06, lon: 31.25 })).toBe("Elsewhere");
  });
});

describe("categoryOf", () => {
  it("cuts to one decimal, as the standard asks", () => {
    expect(categoryOf(9.09).code).toBe("good");
    expect(categoryOf(9.1).code).toBe("moderate");
    expect(categoryOf(35.49).code).toBe("moderate");
    expect(categoryOf(225.5).code).toBe("hazardous");
    expect(categoryOf(900)).toBe(CATEGORIES.at(-1));
    expect(categoryOf(0).rank).toBe(0);
  });
  it("knows the WHO limit for a day", () => expect(WHO.limit).toBe(15));
});

describe("places", () => {
  it("starts with Peshawar", () => expect(linkTo(FIRST)).toBe("/world/peshawar-1168197"));
  it("finds every city by its own link", () => {
    for (const city of CITIES) expect(cityOf(idIn(linkTo(city).split("/").at(-1))!)).toBe(city);
  });
  it("looks only at the number", () => {
    expect(idIn("anything-you-like-1172451")).toBe(1172451);
    expect(idIn("1172451")).toBe(1172451);
    expect(idIn("lahore")).toBeNull();
    expect(idIn("lahore1172451")).toBeNull();
    expect(idIn(undefined)).toBeNull();
  });
  it("makes links for names in any script", () => {
    expect(linkTo({ id: 7, name: "São Paulo" })).toBe("/world/sao-paulo-7");
    expect(linkTo({ id: 7, name: "پشاور" })).toBe("/world/7");
  });
  it("finds cities without their accents, largest first", () => {
    expect(findCities("bogota")[0]?.name).toBe("Bogotá");
    expect(findCities("pesh")[0]?.name).toBe("Peshawar");
    expect(findCities("york").map((city) => city.name)).toEqual(["York", "New York City"]);
    expect(findCities("  ")).toEqual([]);
    expect(findCities("a", 5)).toHaveLength(5);
    const twice = findCities("pre", 50).filter(({ name }) => name === "Presidente Prudente");
    expect(twice).toHaveLength(1);
  });
  it("finds a country's largest cities, after cities that are called so", () => {
    expect(findCities("pakistan", 2).map((city) => city.name)).toEqual(["Karachi", "Lahore"]);
    expect(findCities("india", 2).map((city) => city.name)).toEqual(["Indianapolis", "Mumbai"]);
  });
  it("finds cities by their names in other alphabets", async () => {
    const names = await otherNames();
    expect(names).toHaveLength(CITIES.length);
    const first = (text: string) => findCities(text, 1, names)[0]?.name;
    expect(
      ["لاہور", "پشاور", "القاهرة", "東京", "北京", "Москва", "서울", "दिल्ली"].map(first),
    ).toEqual([...["Lahore", "Peshawar", "Cairo", "Tokyo", "Beijing", "Moscow", "Seoul", "Delhi"]]);
    expect(["Zürich", "N'Djamena", "São Paulo 2"].some(inOtherLetters)).toBe(false);
  });
  it("asks for small towns in the languages of the letters", () => {
    expect(languagesOf("Murree")).toEqual(["en"]);
    expect(languagesOf("مری")).toContain("ur");
    expect(languagesOf("箱根")).toContain("ja");
    expect([longEnough("Ur"), longEnough("Rom"), longEnough("東京")]).toEqual([false, true, true]);
  });
  it("names countries", () => {
    expect(countryName("PK")).toBe("Pakistan");
    expect(countryName("??")).toBe("??");
  });
  it("offers the big cities around, but not the place itself", () => {
    expect(bigNear(FIRST, 3).map((city) => city.name)).toEqual(["Rawalpindi", "Kabul", "Srinagar"]);
  });
  it("finds the nearest city", () =>
    expect(nearestCity({ lat: 34.2, lon: 71.7 }).name).toBe("Peshawar"));
});

describe("distances", () => {
  it("takes the short way over the date line", () => {
    expect(kmBetween({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 })).toBeCloseTo(22.3, 0);
  });
  it("follows the Earth's surface between countries", () => {
    const [karachi, london] = [cityOf(1174872)!, cityOf(2643743)!];
    expect(kmAround(karachi, london)).toBeGreaterThan(6200);
    expect(kmAround(karachi, london)).toBeLessThan(6400);
  });
});

const sensor = (id: number, value: number | null, more: Partial<LiveSensor> = {}): LiveSensor => ({
  id,
  name: `Sensor ${id}`,
  lat: 34,
  lon: 71.5,
  km: id,
  official: false,
  network: "AirGradient",
  latest: value ?? 0,
  measured_at: new Date(NOW).toISOString(),
  hours: Array.from({ length: 193 }, () => value),
  ...more,
});
const air = (sensors: LiveSensor[]): PlaceAir => ({
  at: new Date(NOW).toISOString(),
  start: new Date(HOUR_NOW - 193 * HOUR).toISOString(),
  sensors,
  found: sensors.length,
});
const model = (value: number | null, offset = 5 * HOUR): Modelled => ({
  start: HOUR_NOW - 9 * DAY,
  hours: Array.from({ length: 14 * 24 }, () => value),
  zone: "Asia/Karachi",
  offset,
});

describe("averageOf", () => {
  const hours = [10, 20, null, 30];
  it("needs three quarters of the hours", () => {
    expect(averageOf(hours, 0, 0, 4 * HOUR)).toBe(20);
    expect(averageOf(hours, 0, 1 * HOUR, 4 * HOUR)).toBeNull();
  });
  it("counts hours before the first and after the last as missing", () => {
    expect(averageOf([10, 10], 0, -1 * HOUR, 2 * HOUR)).toBeNull();
    expect(averageOf([10, 10, 10], 0, 0, 4 * HOUR)).toBe(10);
    expect(averageOf(undefined, 0, 0, HOUR)).toBeNull();
  });
});

describe("judgeTime", () => {
  it("prefers official monitors and shows their median as it is", () => {
    const monitors = [30, 10, 20, 900].map((v, i) => sensor(i + 1, v, { official: true }));
    const now = lastDay(PESHAWAR, air([...monitors, sensor(9, 77)]), model(50))!;
    expect(now).toMatchObject({ kind: "monitors", value: 20, beside: 77 });
    expect(now.used).toHaveLength(3); // the nearest three, as in the study
  });
  it("corrects sensors with the help of the air model", () => {
    const now = lastDay(PESHAWAR, air([1, 2, 3].map((id) => sensor(id, 200))), model(120))!;
    expect(now.kind).toBe("both");
    expect(now.evidence).toMatchObject({ sensors: 200, model: 120, count: 3, sensor_community: 0 });
    expect(now.value).toBeLessThan(200);
    expect(now.low).toBeLessThan(now.value);
    expect(now.high).toBeGreaterThan(now.value);
  });
  it("counts Sensor.Community's share among the sensors it uses", () => {
    const other = { network: "SensorCommunity" };
    const now = lastDay(PESHAWAR, air([sensor(1, 9), sensor(2, 9, other)]), model(9))!;
    expect(now.evidence.sensor_community).toBe(0.5);
  });
  it("makes do with what is left", () => {
    expect(lastDay(PESHAWAR, air([sensor(1, 50)]), null)?.kind).toBe("sensors");
    expect(lastDay(PESHAWAR, air([]), model(40))?.kind).toBe("model");
    expect(lastDay(PESHAWAR, null, model(40), NOW)?.kind).toBe("model");
    expect(lastDay(PESHAWAR, air([sensor(1, null)]), model(null))).toBeNull();
    expect(lastDay(PESHAWAR, null, null, NOW)).toBeNull();
  });
  it("uses only the time it is asked about", () => {
    const rising = sensor(1, 0, { hours: Array.from({ length: 193 }, (_, i) => i) });
    const { start, ...rest } = air([rising]);
    const from = Date.parse(start) + DAY;
    const day = judgeTime(PESHAWAR, { ...rest, start }, null, from, from + DAY)!;
    expect(day.evidence.sensors).toBe(35.5); // hours 24 to 47
  });
});

describe("daysAround", () => {
  const days = daysAround(PESHAWAR, air([sensor(1, 60)]), model(50), NOW);
  it("goes by the place's own clock", () => {
    // It is 19:20 on the 25th in Peshawar.
    expect(days.map((d) => d.date).slice(5, 9)).toEqual([
      "2026-12-23",
      "2026-12-24",
      "2026-12-26",
      "2026-12-27",
    ]);
    const late = Date.parse("2026-12-25T19:30:00Z"); // half past midnight there
    expect(daysAround(PESHAWAR, null, model(50), late)[6]?.date).toBe("2026-12-25");
  });
  it("uses sensors for the past, and only the air model for what is to come", () => {
    expect(days.filter((d) => !d.coming).every((d) => d.judged?.kind === "both")).toBe(true);
    expect(days.filter((d) => d.coming).map((d) => d.judged?.kind)).toEqual(Array(4).fill("model"));
  });
  it("does without the air model", () => {
    const alone = daysAround(PESHAWAR, air([sensor(1, 60)]), null, NOW);
    expect(alone.slice(0, 7).every((d) => d.judged?.kind === "sensors")).toBe(true);
    expect(alone.slice(7).every((d) => d.judged === null)).toBe(true);
  });
});

describe("spreadOut", () => {
  const at = (km: number, lat: number, lon: number) => ({ km, lat, lon });
  it("labels the nearest and then the ones furthest from those with a label", () => {
    const [near, beside, far, middle, gone] = [
      at(1, 34, 71.5),
      at(1.2, 34.002, 71.5), // 200 m from the nearest
      at(9, 34.08, 71.5),
      at(5, 34, 71.55),
      at(20, 34.18, 71.5), // outside the picture
    ];
    expect(spreadOut([near, beside, middle, far, gone], 7)).toEqual([near, far, middle]);
    expect(spreadOut([near, beside, middle, far, gone], 2)).toEqual([near, far]);
    expect(spreadOut([gone], 3)).toEqual([]);
  });
});

describe("sentences", () => {
  const used = (count: number) => Array.from({ length: count }, () => null) as never[];
  it("say what a number rests on", () => {
    expect(basisOf({ kind: "monitors", used: used(1) }, 9)).toBe(
      "Measured by the nearest official monitor",
    );
    expect(basisOf({ kind: "both", used: used(6) }, 9)).toBe(
      "From the 6 nearest low-cost sensors and the air model",
    );
    expect(basisOf({ kind: "sensors", used: used(2) }, 9)).toBe(
      "From the 2 nearest low-cost sensors",
    );
  });
  it("claim that nobody measures only where that is known", () => {
    const said = (there?: number) => basisOf({ kind: "model", used: [] }, there);
    expect(said()).toBe("This is an estimate by the air model");
    expect(said(0)).toMatch(/^Nobody near here shares live readings\./);
    expect(said(1)).toMatch(/^The only live sensor near here has too few hours/);
    expect(said(5)).toMatch(/^The live sensors near here have too few hours/);
  });
  it("say where such numbers were tested", () => {
    const [lahore, nairobi, seoul] = [
      { lat: 31.6, lon: 74.4 },
      { lat: -1.3, lon: 36.8 },
      { lat: 37.6, lon: 127 },
    ];
    expect(testedWhere(lahore, { region: "Dirty air" })).toBe("on days with air as dirty as this");
    expect(testedWhere(lahore, { region: "South Asia" })).toBe("in South Asia");
    expect(testedWhere(nairobi, { region: "Elsewhere" })).toContain("few monitors");
    expect(testedWhere(seoul, { region: "Elsewhere" })).toContain("outside East Asia");
    const tested = { cities: 1, monitors: 1200, within: 0.913, region: "South Asia" };
    expect(inTests(lahore, tested as never)).toBe(
      "We tested this in 1 city in South Asia, against 1,200 official monitors it hadn’t seen. " +
        "The range held on 91% of the days.",
    );
  });
  it("stay short", () => {
    expect(shorten("Small industrial development board")).toBe("Small industrial develo…");
    expect(shorten("Abasyn University")).toBe("Abasyn University");
    expect([0.02, 0.31, 1.24, 9.97, 804.3, 12_345].map(distance)).toEqual([
      "100 m",
      "300 m",
      "1.2 km",
      "10 km",
      "804 km",
      "12,345 km",
    ]);
  });
});

describe("testsLike", () => {
  it("compares every kind of number at the same level of dust and in the same region", () => {
    const clean = testsLike("model", { lat: 52.5, lon: 13.4 }, { model: 8 });
    expect(new Set(Object.values(clean).map((one) => one.region))).toEqual(new Set(["Europe"]));
    const dirty = testsLike("both", PESHAWAR, { sensors: 180, model: 90, count: 6 });
    expect(new Set(Object.values(dirty).map((one) => one.region))).toEqual(new Set(["Dirty air"]));
    expect(dirty.monitors.error).toBeLessThan(dirty.both.error);
    expect(dirty.both.error).toBeLessThan(dirty.model.error);
  });
});

describe("sunOver", () => {
  const at = (time: string) => sunOver(Date.parse(time));
  it("follows the seasons", () => {
    expect(at("2026-12-21T20:50:00Z").lat).toBeCloseTo(-23.44, 1);
    expect(at("2026-06-21T08:25:00Z").lat).toBeCloseTo(23.44, 1);
    expect(at("2026-03-20T14:46:00Z").lat).toBeCloseTo(0, 1);
  });
  it("follows the day, a quarter of an hour early in November and late in February", () => {
    expect(at("2026-11-03T12:00:00Z").lon).toBeCloseTo(-4.1, 1);
    expect(at("2026-02-11T12:00:00Z").lon).toBeCloseTo(3.55, 1);
    expect(at("2026-11-03T18:00:00Z").lon).toBeCloseTo(-94.1, 1);
    expect(Math.abs(at("2026-11-03T23:43:36Z").lon)).toBeCloseTo(180, 1);
  });
});

describe("rough", () => {
  it("doesn't claim more than is known", () => {
    expect([139.4, 9.96, 9.94, 0.04, 3.25].map(rough)).toEqual(["139", "10", "9.9", "0", "3.3"]);
  });
});

const row = (id: number, lat: number, lon: number, pm25: number, sensorType = "Small Sensor") => ({
  locationId: id,
  locationName: `Place ${id}`,
  latitude: lat,
  longitude: lon,
  sensorType,
  pm25,
  measuredAt: new Date(NOW).toISOString(),
  dataSource: sensorType === "Reference" ? "OpenAQ" : "AirGradient",
});

describe("gather", () => {
  const now = gather([
    row(1, 34.01, 71.58, 150),
    row(2, 34.02, 71.58, 250),
    row(3, 31.55, 74.35, 90),
    row(4, 31.56, 74.36, 60, "Reference"),
    row(5, 0, 0.02, 5),
    row(6, 0, -0.02, 5), // the same square, on the other side of Greenwich
  ]);
  it("counts sensors and official monitors", () => {
    expect(now).toMatchObject({ sensors: 6, official: 1 });
  });
  it("merges neighbours, and takes the official value where there is one", () => {
    expect(now.lights).toEqual([
      [71.6, 34, 2, 0, 200],
      [74.4, 31.6, 2, 1, 60],
      [0, 0, 2, 0, 5],
    ]);
    expect(now.cities[FIRST.rank]).toEqual([2, 0, 200]);
    expect(now.cities[cityOf(1172451)!.rank]).toEqual([2, 1, 60]);
  });
  it("has an entry for every city, also for those without a sensor", () => {
    expect(now.cities).toHaveLength(CITIES.length);
    expect(now.cities[0]).toEqual([0, 0, null]);
  });
});

describe("hourly", () => {
  const start = Date.parse("2026-12-25T10:00:00Z");
  const at = (hour: number, value: number | null) => ({
    timebucket: new Date(start + hour * HOUR).toISOString(),
    value,
  });
  it("puts hours in their place and drops what can't be true", () => {
    const data = [at(0, 5.04), at(1, 0), at(2, 1500), at(3, null), at(9, 7), at(-1, 7)];
    expect(hourly(data, { start, count: 5, late: false })).toEqual([5, 0, null, null, null]);
  });
  it("moves official hours, which are named by their end", () => {
    const data = [at(1, 12), at(2, 0), at(0, 9)];
    expect(hourly(data, { start, count: 3, late: true })).toEqual([12, null, null]);
  });
});

describe("insteadOf", () => {
  const some = (network: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ network, id: `${network} ${i}` }));
  const day = (known: number) => Array.from({ length: 30 }, (_, i) => (i >= 30 - known ? 5 : null));
  it("asks as many others as have gaps", () => {
    const all = some("AirGradient", 9);
    const asked = new Map(all.slice(0, 6).map((one, i) => [one, day(i < 2 ? 17 : 18)]));
    expect(insteadOf(all, asked, 6)).toEqual(all.slice(6, 8));
    expect(insteadOf(all, new Map(all.map((one) => [one, undefined])), 6)).toEqual([]);
  });
  it("leaves out a network that had a gap itself", () => {
    const [down, up] = [some("SensorCommunity", 8), some("AirGradient", 3)];
    const all = [down[0]!, up[0]!, ...down.slice(1), up[1]!, up[2]!];
    const asked = new Map(all.slice(0, 6).map((one) => [one, day(one === up[0] ? 24 : 17)]));
    expect(insteadOf(all, asked, 6)).toEqual([up[1], up[2]]);
  });
  it("asks nobody else when enough of them count", () => {
    const all = some("OpenAQ", 9);
    expect(insteadOf(all, new Map(all.slice(0, 3).map((one) => [one, day(24)])), 3)).toEqual([]);
  });
});

describe("the server part", () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does only so much at once, and refuses when too many wait", async () => {
    const turn = inTurn(2, 1);
    const release: (() => void)[] = [];
    const work = vi.fn(() => new Promise<void>((done) => void release.push(done)));
    const first = [turn(work), turn(work), turn(work)];
    await expect(turn(work)).rejects.toMatchObject({ status: 503 });
    expect(work).toHaveBeenCalledTimes(2);
    release[0]!();
    await first[0];
    await Promise.resolve();
    expect(work).toHaveBeenCalledTimes(3);
    release.forEach((done) => done());
    await Promise.all(first);
  });

  it("hands out an old answer while it fetches a new one", async () => {
    const kept = keep<number>({ young: 1000, old: 5000 }, 100, 2);
    const load = vi.fn(async () => Date.now() - NOW);
    expect(await kept("a", load)).toBe(0);
    vi.advanceTimersByTime(900);
    expect(await kept("a", load)).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1100);
    expect(await kept("a", load)).toBe(0); // old, but it does for now
    await vi.advanceTimersByTimeAsync(0);
    expect(await kept("a", load)).toBe(2000);
    vi.advanceTimersByTime(9000);
    expect(await kept("a", load)).toBe(11_000); // too old to use
  });

  it("stops waiting for a slow answer, and has it for the next try", async () => {
    const kept = keep<string>({ young: 1000, old: 5000 }, 100, 2);
    const load = () => new Promise<string>((done) => setTimeout(() => done("late"), 300));
    const first = expect(kept("a", load)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await vi.advanceTimersByTimeAsync(200);
    expect(await kept("a", load)).toBe("late");
  });

  it("prefers a very old answer to none, but has none to begin with", async () => {
    const kept = keep<string>({ young: 1, old: 2 }, 100, 2);
    const broken = () => Promise.reject(new Trouble(502, "gone"));
    await expect(kept("a", broken)).rejects.toMatchObject({ status: 502 });
    expect(await kept("a", async () => "once")).toBe("once");
    vi.advanceTimersByTime(60_000);
    expect(await kept("a", broken)).toBe("once");
  });

  it("asks for coordinates it can use", async () => {
    for (const query of ["", "lat=1", "lat=95&lon=1", "lat=1&lon=x", "lat=1e1&lon=2"])
      await expect(
        respond(async () => placeAir(new URLSearchParams(query)), 1, 1).then((r) => r.status),
      ).resolves.toBe(400);
  });

  it("puts together what is around a place", async () => {
    const start = HOUR_NOW - 193 * HOUR;
    const history = Array.from({ length: 194 }, (_, i) => ({
      timebucket: new Date(start + i * HOUR).toISOString(),
      value: 40,
    }));
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      if (url.includes("/area"))
        return Response.json({
          data: [
            row(1, 34.1, 71.58, 80),
            row(2, 34.02, 71.58, 70, "Reference"),
            row(3, 34.22, 71.8, 60), // in the box, but 31 km away
            row(4, 34.0, 71.58, 5000), // broken
          ],
        });
      if (url.includes("/history")) return Response.json({ data: history });
      return Response.json({ ownerName: null, provider: "AirNow", licenses: ["US Public Domain"] });
    });
    const answer = await respond(
      async () => placeAir(new URLSearchParams("lat=34.0083&lon=71.5785")),
      300,
      3600,
    );
    expect(answer.headers.get("cache-control")).toContain("s-maxage=300");
    const found = (await answer.json()) as PlaceAir;
    expect(found.found).toBe(2);
    expect(found.sensors.map((s) => s.id)).toEqual([2, 1]);
    expect(found.sensors[0]).toMatchObject({ official: true, owner: "AirNow", km: 1.1 });
    expect(found.sensors[0]!.hours).toHaveLength(193);
    expect(found.sensors[0]!.hours!.every((v) => v === 40)).toBe(true);
    expect(asked[0]).toContain("xmin=71.3");
    expect(lastDay(PESHAWAR, found, null)).toMatchObject({ kind: "monitors", value: 40 });
  });

  it("says so when the map can't be reached, and never lets that be kept", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    const answer = respond(async () => placeAir(new URLSearchParams("lat=1&lon=1")), 1, 1);
    await vi.advanceTimersByTimeAsync(5000);
    const { status, headers } = await answer;
    expect([status, headers.get("cache-control")]).toEqual([502, "no-store"]);
  });
});

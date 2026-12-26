# ADR-014: Any place in the world, with how sure its number is

**Status:** accepted, 2026-12-25. Builds on [ADR-011](011-live-data.md) and [ADR-013](013-the-valley-and-data-in-3d.md).

## Context

The owner asked for the whole world: Peshawar at first, then any place someone picks, in 3D.

World maps of air quality exist, and [section 1.2 of the spec](../SPEC.md) says that Veridair isn't one more of them. They mostly show a number without saying what it rests on. That matters, because most of the world isn't measured:

- On 25 December 2026, AirGradient's open map had 15,185 live PM2.5 sensors. Only 3,172 of them were official monitors.
- Of the 369 cities where more than a million people live, 46 had a live official monitor within 25 km, 110 had only low-cost sensors, and 213 had nothing on this map. Some of those have official monitors whose readings aren't on it.
- Pakistan has 8 such cities. Seven have low-cost sensors, Hyderabad has none, and no city there has an official monitor with live data on the map.

So the page is about trust. **Every number says what it rests on, how wide the range around it is, and how often such ranges held where we could check.**

## What was measured

A year of daily averages (20 December 2025 to 24 December 2026) at 1,296 official monitors, compared with what was around each one: other official monitors, low-cost sensors, and the CAMS air model. Low-cost sensors read too low in clean air, and too high in very dirty air. How much depends on the region, so there is one formula for each kind of evidence, with a part for each region. In regions where few cities can be checked, the range is wider.

Each formula was tested in cities it hadn't seen. The table shows how far the shown value usually is from the official one, and the share of days on which the 90% range held.

| Region | Official monitors near by | Sensors and air model | Air model only |
|---|---|---|---|
| Europe | 19%, held on 93% | 25%, held on 93% | 29%, held on 91% |
| North America | 18%, held on 92% | 26%, held on 92% | 40%, held on 92% |
| South Asia | 23%, held on 92% | 25%, held on 95% | 35%, held on 94% |
| East Asia | 12%, held on 91% | as elsewhere | 25%, held on 92% |
| Southeast Asia | as elsewhere | 23%, held on 93% | 31%, held on 91% |
| South America | 12%, held on 91% | as elsewhere | 24%, held on 94% |
| Oceania | as elsewhere | as elsewhere | 27%, held on 93% |
| Elsewhere | 24%, held on 93% | 39%, held on 92% | 56%, held on 91% |
| Very dirty days, all regions | 17%, held on 91% | 30%, held on 94% | 36%, held on 92% |

Without the correction, the sensors were 39% off in North America, 52% in Europe and 58% in South Asia.

A single formula for the whole world would have been wrong where it matters most: tested on a region it hadn't seen, its "90%" range held on only 38% of the days in South Asia.

`scripts/world.py study` fetches the data, `scripts/world.py evidence` learns from it, and [evidence.py](../../packages/veridair_ml/src/veridair_ml/evidence.py) holds the method.

## Decision

**One public page, `/world`.** It opens with Peshawar. The landing page has the same search and globe, and the menu of the signed-in pages leads there too. A link to another place looks like `/world/lahore-1172451`: the number is the one in GeoNames, and only the number counts. A link with only a name, such as `/world/lahore`, leads to the largest city that is called so.

**The search** knows the 2,004 packed cities by their names in every alphabet, and lists a country's largest ones when somebody types its name. The names in other alphabets are a file of their own, which only such a search loads. Smaller towns come from Open-Meteo's place search. That knows a name only in the language it is asked for, so the page asks in every likely one: Urdu, Arabic and Persian for Arabic letters, for example.

**The value** is the PM2.5 average of the last 24 hours, because the official categories are made for that. It comes from the best evidence there is:

1. Official monitors within 25 km: the median of the three nearest, as measured.
2. Low-cost sensors within 25 km: the median of the six nearest, corrected together with the air model.
3. The air model alone, corrected.

A sensor counts if it has at least 18 of the 24 hours. Where one doesn't, the next one is asked instead.

**In 3D:**

- The land around the place, with its true hills, water and streets, as thick with haze as its air. Each live sensor is a column of light. Where nobody measures, one empty, dashed column stands for the estimate.
- The Earth hangs in the evening sky above it. Every live sensor is a light on it, and big cities without any are hollow rings. Turn it and click a city to go there.

**Everything is there without 3D too:** a search, a list of the sensors with their owners, and a table of the big cities with a filter by country.

**Who asks whom:**

```mermaid
flowchart LR
  page["Page /world"]
  land["Land worker"]
  routes["Web app's server<br/>GET /api/world/now<br/>GET /api/world/place"]
  tiles["Heights (Mapterhorn),<br/>streets (OpenFreeMap)"]
  meteo["Open-Meteo:<br/>air model, place names"]
  map["AirGradient's open map"]
  packed["Packed with the app:<br/>2,004 cities, the globe,<br/>formulas, category bands"]
  script["scripts/world.py,<br/>before a release"]

  page --> land -->|"hills, water, streets"| tiles
  page -->|"estimate, search"| meteo
  page -->|"every live sensor,<br/>or those near a place"| routes
  routes -->|"4 requests at a time"| map
  page --> packed
  packed -->|"written by"| script
  meteo & map -.->|"a year of days"| script
```

- **Two routes in the web app** stand between the page and AirGradient's map, because the map doesn't let other websites read it directly. They are in the web app and not in the API, because the public site runs without the API. They aren't part of the API's contract, so their types can't come from there. They are in one file, [types.ts](../../apps/web/lib/world/types.ts), which both sides use, so neither can change alone.

  | Route | Answers | Kept |
  |---|---|---|
  | `GET /api/world/now` | The number of sensors in every 0.1° square, and what each packed city has | 10 minutes, then renewed in the background |
  | `GET /api/world/place?lat&lon` | Up to 60 sensors within 25 km, and eight days of hours for those that can count | 5 minutes, then renewed in the background |

- **The page itself is made ahead of time,** so it opens without waiting for a server. A page for another place is made when somebody first asks for its link, and then kept. Whoever picks a place inside the app never waits for one: the page is there already, and only its link changes.
- **The browser asks Open-Meteo itself.** The service is free for a number of requests from each address, and one server for all visitors would use that up.
- **The place's own coordinates go out rounded** to 0.01°, about a kilometre. "Use my location" never leaves the browser: it only picks the nearest packed city.
- **The heights come from Mapterhorn** and not from the elevation tiles on AWS, which had mountains in the wrong places in our tests. The land waits for them, because the camera picks its side by the hills. If they can't be fetched, the land is flat. No hills are made up.
- **The formulas are learned in Python and used in TypeScript.** `scripts/world.py` writes them to a file, along with 96 examples of what must come out. A test checks that the page gets the same.

## Consequences

- The public site shows live air for the first time. Its network pages still play back the simulated demo.
- Where there is nothing to compare with, nobody can check the range. The page says so.
- The ranges were learned from daily averages. The latest reading of a single sensor is shown as it is, without a range.
- Forecast days use the air model's formula, which was tested on past days. The page says that a forecast can miss by more.
- AirGradient's map and Open-Meteo are free services without promises, and Open-Meteo's is for non-commercial use. If one of them doesn't answer, the page works with what is left and says what is missing. A commercial product would need a paid plan or its own copy of the CAMS data.
- For a new place, the browser fetches between 0.4 and 2 MB of hills and streets. These servers learn roughly which place is looked at.
- The first list of the world's sensors takes the server a while: it is 3.3 MB, and the map sends it uncompressed. The page doesn't wait for it, and shows the place before the globe has its lights.
- When a whole network has a gap, as Sensor.Community had for seven hours on 25 December 2026, its sensors don't count for that day, and the estimate takes over. The page says which it is.
- The globe has no borders, because some are disputed. Country names are the ones in GeoNames.
- The formulas get old as sensors and their firmware change. Run `study` and `evidence` again once a year.
- Signed-in pages for any place, with calibration and drift, are a second step. They need a server that is always on.

## Alternatives

- **A model map over the whole globe.** It looks fuller, but would hide the page's main point: where nobody measures.
- **Free coordinates instead of cities in links.** Names in links would then have to be trusted, and anyone could make a page about "Lahore" that shows another place.
- **OpenAQ directly.** It has more official monitors, but it needs a key, and one key would have to serve all visitors.
- **Satellite maps.** The yearly ones are too old to say anything about today.

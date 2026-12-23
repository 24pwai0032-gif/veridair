# ADR-011: Live data from AirGradient's map, and a way to run without Docker

**Status:** accepted, 2026-12-23. Adds to ADR-001 and ADR-002.

## Context

The demo played back a simulated network. The owner asked for real, live data.

- OpenAQ, the source in the spec, needs a personal key. A new visitor doesn't have one.
- Peshawar has live low-cost sensors, but no official monitor with live data. Nor does the rest of Pakistan: in a box drawn around the country, the map we use shows 38 such monitors, and all of them are in India (2026-12-23). Without a reference beside a sensor there is nothing to calibrate against.
- The owner's laptop has less than 1 GB of free memory. The Docker stack needs about 4 GB.

## Decision

**Source.** AirGradient's open map (`map-data.airgradient.com`). It needs no key, and it carries AirGradient's own sensors as well as stations from OpenAQ and Sensor.Community. When a sensor measures only dust, its weather comes from Open-Meteo.

**History first, then every 15 minutes.** Adding a sensor loads 90 days: hourly averages, and 15-minute ones for the last two weeks. After that a scheduled job runs at 2, 17, 32 and 47 minutes past the hour. It goes back three hours each time, because the newest average is still filling and a short gap can still close.

**Two networks,** because no single place shows everything:

| Network | What it shows |
|---|---|
| Peshawar | The local air, live, from every sensor within 25 km. Not calibrated, and the pages say why. |
| Hampton, Virginia | Four low-cost sensors within 20 m of an official monitor. Their calibrations are trained and tested on real data. |

**Any other place.** On the Network page, someone types a place, sees its live sensors and adds the ones they want.

**Credit.** The map's data is under CC BY-SA 4.0. Each site stores its licence and credit. Every page with its readings, the public page and the PDF show them, with links and a note on what we changed. Corrected readings that we publish keep the same licence.

**Without Docker.** `scripts/live.py` starts everything on one computer:

- PostgreSQL without TimescaleDB is enough. Then `readings` is an ordinary table, and `readings_1h` and `readings_1d` are views. The migration looks at what the server offers.
- `REDIS_URL=memory://` replaces Redis with a stand-in inside the API process, which also runs the jobs.
- The database has its own files in `data/live` and its own port. A database that is already on the computer isn't touched.

## Consequences

- The map is a free service without promises. When it doesn't answer, the history stays, the pages show the age of the last reading, and a new try follows a minute later. We send at most four requests at a time and ask only for what is new.
- A laptop sleeps, and our job scheduler then starts every run it missed, all at once. So runs of the same job keep a minimum distance: one update catches up and the rest do nothing. Jobs that write to the same network also take turns.
- A laptop is often off at night, when drift is checked and, on the 1st, last month's report is made. So both also run at the start of the program. A report that somebody deleted isn't made again.
- The map names an official monitor's hours by their end, so the connector moves them by one hour. A few providers do it differently. Every calibration checks the clocks first (ADR-012).
- An official monitor's hour is published up to three hours after it ends. So a monitor counts as offline after 5 hours, and a sensor after 3.
- PM2.5 from AirGradient's own sensors arrives already corrected with US EPA's general formula. Our calibration improves on that, not on the raw signal.
- Without continuous aggregates, long ranges are computed for each request. A 90-day chart for one sensor takes about 0.1 s (p95) on the laptop. That is fine for dozens of sensors, not for the 500 in the spec.
- With `memory://` there can be only one process, and a restart ends all sessions. Jobs that were waiting are marked as failed, so nobody waits for them.
- A public server keeps Redis, the separate worker and TimescaleDB (ADR-008). CI tests both setups.

## Alternatives

- **OpenAQ with a key.** Still supported, for anyone who has one.
- **SQLite or DuckDB on the laptop.** Smaller, but every query would need a second version, and the laptop would no longer run what the server runs.
- **Only Peshawar.** The product's main promise, a measured error for every sensor, would have been visible on simulated data only.

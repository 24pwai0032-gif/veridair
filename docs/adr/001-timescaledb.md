# ADR-001: TimescaleDB for time series

**Status:** accepted, 2026-12-19

## Context
500 sensors reporting hourly produce about 4.4 million rows a year. The dashboard has to draw a 90-day series with a p95 under 150 ms.

## Decision
Use PostgreSQL 16 with TimescaleDB. `readings` and `calibrated_readings` are hypertables. `readings_1h` and `readings_1d` are continuous aggregates, and the API picks raw, hourly or daily data from the requested range.

## Consequences
- Long ranges read pre-computed rows, so charts stay fast as history grows.
- The host must offer TimescaleDB with continuous aggregates. Some managed Postgres services only include the Apache-licensed edition, which has no continuous aggregates. Check this before choosing a host in Phase 6.
- `readings` has no `workspace_id` column, because the key is `(sensor_id, ts)`. Every query reaches readings through `sensors`, which has one.

## Alternative
Plain Postgres with our own roll-up tables: works on any host, but we would have to write and test refresh logic ourselves.

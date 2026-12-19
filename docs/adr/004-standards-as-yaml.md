# ADR-004: Standards are verified YAML files

**Status:** accepted, 2026-12-19

## Decision
Each standard is one YAML file with its official `source_url`, a `verified` flag and the date it was checked. A file with a gap, an overlap or no source fails to load. The interface shows an "unverified standard" badge when `verified` is false.

## What was checked
| Standard | Source | Result |
|---|---|---|
| `us_epa_2024` | EPA-403/B-26-003 (May 2026), Table 6 and footnote 4 | Every value in the spec matches, including 325.4 µg/m³ at AQI 500 |
| `who_aqg_2021` | WHO 2021 guidelines, Table 3.26 | PM2.5, NO2 and CO match |
| `eu_eaqi`, `uk_daqi`, `in_naqi`, `eu_2030_limits` | Not verified yet | Not shipped |

## Details that change results
- EPA truncates concentrations before the lookup and doesn't round them.
- NO2 converts to ppb with 24.45 / 46.01 = 0.5314. The spec's text says 0.5319, which doesn't match its own formula.

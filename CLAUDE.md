# Veridair: instructions for Claude Code

## Always
- Read docs/SPEC.md before any task. Follow the phase order in Section 13. Do not skip acceptance checks.
- Where docs/adr differs from the spec, the ADR wins: it records a correction and the reason for it.
- Architecture and contracts first: update OpenAPI schemas / SQL migrations / ADRs before implementation code.
- All ML logic lives in packages/veridair_ml with unit tests. Notebooks only import from it.
- Time series: chronological splits only. Never random-split. Never use (GT) reference columns as features for a (GT) target.
- UCI data: replace -200 with NaN first. Research/course use only; never bundle UCI into production artefacts.
- AQI breakpoints and legal limits: use only values in Section 8 or values fetched from the official source with source_url and verified flag. Never guess numbers.
- MAPIE: use the v1 API (SplitConformalRegressor/Classifier, predict_interval, predict_set).
- Every tenant query is scoped by workspace_id.
- Frontend types come from the generated OpenAPI client. No hand-written API types.
- UI: follow docs/adr/010-living-sky-and-3d.md, docs/adr/013-the-valley-and-data-in-3d.md, docs/adr/014-any-place-in-the-world.md and apps/web/app/tokens.css, not Section 9.2. Nothing may exist only in 3D. Skeletons not spinners. Respect prefers-reduced-motion. Charts never receive more than 2,000 points.
- Agents: every number in an answer must come from a tool result.
- Never add Claude attribution to commits or pull requests.

## Commands
`make <task>` on Linux or macOS, `./tasks.ps1 <task>` on Windows.

| Task | What it does |
|---|---|
| live | live data on this computer, without Docker |
| dev | docker compose up (core services) |
| full | docker compose up with every service |
| test | pytest and vitest |
| e2e | playwright |
| lint | ruff, mypy, eslint, tsc |
| seed | demo data |
| notebook | run the notebooks headless |
| openapi | export docs/openapi.json and the TypeScript types |

## This repo on a small Windows laptop
- About 1 GB of RAM is free. Run heavy steps one at a time; the full Docker stack is checked in CI.
- Windows Smart App Control blocks very new native wheels. `exclude-newer` in pyproject.toml handles this, so don't move it to within about a month of today.

## Definition of done for any task
Tests pass, lint clean, types clean, acceptance check for the current phase still green, docs updated.

# Veridair

**Verified air data, from any sensor.**

Veridair is a trust layer for low-cost air-quality sensor networks. It calibrates sensors of any brand against a reference, spots the ones that are drifting, and puts readings into official categories with an honest confidence level.

> **Status:** in development. The modelling core and the course notebook work. The API foundation is in place, and the dashboard comes next.

## What's here

| Path | Contents |
|---|---|
| `packages/veridair_ml` | Cleaning, standards, classification, calibration, drift and uncertainty, all tested |
| `apps/api` | FastAPI service, database models and migrations |
| `notebooks/01_course_core_knn.ipynb` | Course project I26: air-quality category prediction with K-NN |
| `notebooks/02_calibration.ipynb` | Calibrating CO and NO₂ sensors, with uncertainty |
| `notebooks/03_drift_uncertainty.ipynb` | How calibrations go stale, and what recalibration fixes |
| `docs/architecture.md` | Diagrams of the system |
| `docs/api.md` | API reference |
| `docs/adr` | Why the main decisions were made |

## Run it

**Notebook and tests** (Python 3.12):

```powershell
./tasks.ps1 setup
./tasks.ps1 test
./tasks.ps1 notebook
```

On Linux or macOS, use `make` in place of `./tasks.ps1`.

**API** (Docker): run `docker compose up`, then open <http://localhost:8000/docs>.

## Data

The notebook uses the [UCI Air Quality dataset](https://archive.ics.uci.edu/dataset/360/air+quality), downloaded on first use. It is licensed for research only, so it is never part of the product.

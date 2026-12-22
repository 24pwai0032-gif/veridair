# Veridair

**Verified air data, from any sensor.**

Low-cost air-quality sensors are everywhere, but their readings are biased, they drift, and every country labels them differently. Veridair is a trust layer on top of them. It calibrates sensors of any brand against a reference, spots the ones going wrong, and puts readings into official categories with an honest confidence level.

![The overview page: the air now, a 3D view of the network with one glass column per site, and the past week](docs/screenshots/overview.jpg)

## What it does

- **Calibrates** a sensor against a reference beside it, and gives every value a 90% range.
- **Watches for drift**, and says whether the sensor or the weather is the likely cause.
- **Checks limits** from US EPA and WHO. It shows how many days *could* be over, not only how many look over. More standards can be added as settings files.
- **Answers questions** in plain language. Every number in an answer comes from your data, and the agent shows its steps.
- **Makes PDF reports** in English, Spanish, Arabic and Urdu.
- **Has a public status page** with EPA's health advice.

| | |
|---|---|
| ![The landing page: scattered readings pass through a bracket and leave as one line](docs/screenshots/landing.jpg) | ![The network on a street map, in the light theme](docs/screenshots/network.jpg) |
| ![A calibration compared with the reference](docs/screenshots/calibration.jpg) | ![Drift alerts](docs/screenshots/drift.jpg) |
| ![An answer from the agent, with a chart](docs/screenshots/answer.jpg) | ![The public status page](docs/screenshots/status.jpg) |

The pictures show a simulated network around Peshawar, not real measurements.

## Try it

You need [Docker](https://docs.docker.com/get-docker/) with about 4 GB of free memory.

```bash
docker compose up --build --detach --wait web worker
docker compose exec api python -m veridair_api.seed
```

Open <http://localhost:3000> and sign in with the account that the second command prints. The whole thing took under 6 minutes on a GitHub Actions machine.

**Without Docker,** the web app can run on recorded answers. It needs Node 24: `./tasks.ps1 offline` on Windows, or `make offline`. Sign in as `demo@example.com` with the password `recorded`.

**To use a real language model,** copy `.env.example` to `.env` and set `LLM_PROVIDER` and `LLM_API_KEY`. Without one, the agent uses a small script that only understands common questions.

## What we found

The first notebook is course project I26, air-quality category prediction with K-NN. All scores come from later months that the models never saw, in the [UCI Air Quality data](https://archive.ics.uci.edu/dataset/360/air+quality).

| Question | Result |
|---|---|
| Can five cheap sensors predict the NO₂ category? | Partly. K-NN scores 0.57 macro-F1 with EPA bands, against 0.12 for always guessing the most common one. But it finds only 10% of the "High" hours. |
| Does calibration beat a simple line fit? | Yes. The error falls from 0.73 to 0.54 mg/m³ for CO, and from 100 to 59 µg/m³ for NO₂. |
| Does a calibration last? | CO, yes. NO₂, no: by winter its 90% range held the true value only 64% of the time. |
| Does recalibrating every month help? | For NO₂, yes. The error halves to 31 µg/m³, and the range holds 88% of the time. |

## Limits

- Calibration needs some weeks beside a reference. Veridair makes that go further, but doesn't replace reference monitors.
- Our evidence comes from one site in Italy in 2004 and 2005, plus simulated data. We haven't tested a calibration at a second real site.
- The agent has been tested with a scripted model, not yet with a real one.
- The health advice is EPA's. The Urdu, Arabic and Spanish wording is unofficial and needs checking by native speakers.

## Find your way around

| Path | Contents |
|---|---|
| [`packages/veridair_ml`](packages/veridair_ml) | Cleaning, standards, classification, calibration, drift and uncertainty |
| [`apps/api`](apps/api) | FastAPI service, background worker and PDF reports |
| [`apps/agents`](apps/agents) | The analyst agent, its safety checks and the health advice |
| [`apps/web`](apps/web) | Next.js web app |
| [`notebooks`](notebooks) | [K-NN categories](notebooks/01_course_core_knn.ipynb), [calibration](notebooks/02_calibration.ipynb), [drift](notebooks/03_drift_uncertainty.ipynb) |
| [`docs/architecture.md`](docs/architecture.md) | Diagrams of the system |
| [`docs/api.md`](docs/api.md) | API reference. With the API running, see also <http://localhost:8000/docs> |
| [`docs/adr`](docs/adr) | Why the main decisions were made |
| [`docs/deploy.md`](docs/deploy.md) | How to put it on a public server |
| [`docs/demo-script.md`](docs/demo-script.md) | Script for a 3-minute demo video |

## Develop

You need Python 3.12 with [uv](https://docs.astral.sh/uv/), and Node 24. On Linux or macOS, use `make` in place of `./tasks.ps1`.

```powershell
./tasks.ps1 setup
./tasks.ps1 test
./tasks.ps1 lint
./tasks.ps1 notebook
```

Tests that need a database skip themselves when there isn't one. GitHub Actions runs all of them, along with the full product in Docker.

## Data

The notebooks download the UCI dataset on first use. It is for research only, so it is never part of the product.

# Veridair

**Verified air data, from any sensor.**

**Live demo: [veridair.amplify.app](https://veridair.amplify.app).** Open [World](https://veridair.amplify.app/world) to see the air of any place right now. For the rest, sign in as `demo@example.com` with any password. That part runs on recorded, simulated data, so look around freely: nothing can be changed.

Low-cost air-quality sensors are everywhere, but their readings are biased, they drift, and every country labels them differently. Veridair is a trust layer on top of them. It calibrates sensors of any brand against a reference, spots the ones going wrong, and puts readings into official categories with an honest confidence level.

![The overview page: the air now, above the real valley of Peshawar in 3D with a column of light at each site, and the past week](docs/screenshots/overview.jpg)

## What it does

- **Shows the air of any place on Earth** in 3D, above its real hills and streets. Every number says what it rests on, and the range that an official monitor would be in, nine times out of ten.
- **Follows live sensors** in any city on [AirGradient's open map](https://www.airgradient.com/map/), with new readings every 15 minutes. You can also upload a CSV file or link OpenAQ stations.
- **Calibrates** a sensor against a reference beside it, and gives every value a 90% range.
- **Watches for drift**, and says whether the sensor or the weather is the likely cause.
- **Checks limits** from US EPA and WHO. It shows how many days *could* be over, not only how many look over. More standards can be added as settings files.
- **Answers questions** in plain language. Every number in an answer comes from your data, and the agent shows its steps.
- **Makes PDF reports** in English, Spanish, Arabic and Urdu.
- **Has a public status page** with EPA's health advice.

| | |
|---|---|
| ![The landing page: the valley in thick haze, and clear inside a frame of calibrated readings](docs/screenshots/landing.jpg) | ![The network among the city's streets in 3D, in the light theme](docs/screenshots/network.jpg) |
| ![Calibration: every test hour in 3D, above or below the reference](docs/screenshots/calibration.jpg) | ![Drift: the error of each sensor as a ribbon, and one that broke through its limit](docs/screenshots/drift.jpg) |
| ![An answer from the agent, with a chart](docs/screenshots/answer.jpg) | ![The public status page](docs/screenshots/status.jpg) |

The pictures above show a simulated network around Peshawar, not real measurements.

## Any place in the world

![The page about the world: Lahore's air today with its range, a column of light at each live sensor, and a globe with everybody who measures](docs/screenshots/world.jpg)

Lahore on the evening of 25 December 2026. Data: AirGradient's open map, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and CAMS via Open-Meteo, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Most maps of the world's air show a number and don't say how far to trust it. But of the 369 cities where more than a million people live, only 46 had an official monitor with open live data on this map that day. 110 had only low-cost sensors, and 213 had none at all.

So we compared a year of low-cost sensors and of the CAMS air model with 1,296 official monitors around the world, and learned how to correct them in each region. In cities that the formulas had never seen, the 90% range held on 91 to 96% of the days. [ADR-014](docs/adr/014-any-place-in-the-world.md) has the details, and the limits.

## See live air on your own computer

![Peshawar's overview with live readings: unhealthy air, seven sites, and a note that no official monitor checks these sensors](docs/screenshots/live.jpg)

Peshawar on the evening of 25 December 2026. Data: The Urban Unit, via AirGradient, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

This shows real sensors, as they report. It needs [Python 3.12](https://www.python.org/downloads/), [PostgreSQL](https://www.postgresql.org/download/) 14 or newer and [Node](https://nodejs.org/) 22 or newer, but no Docker and no keys.

On Windows, double-click `live.cmd`. On Linux or macOS, install [uv](https://docs.astral.sh/uv/) and run `make live`.

The first start loads three months of readings and builds the web app, which takes a few minutes. Then <http://localhost:3000> opens. Sign in as `demo@example.com` with the password `peshawar`. There are two networks:

- **Peshawar:** every live sensor within 25 km. The city has no official monitor to check them against, and the pages say so.
- **Hampton, Virginia:** four low-cost sensors beside an official monitor, calibrated against it.

To follow another city, open Network and look for a place under "Add live sensors". To stop, close the window. The readings stay in `data/live`, and the next start fetches what it missed.

## Run it in Docker

This is the whole product, as on a server. You need [Docker](https://docs.docker.com/get-docker/) with about 4 GB of free memory.

```bash
docker compose up --build --detach --wait web worker
docker compose exec api python -m veridair_api.seed
```

Open <http://localhost:3000> and sign in with the account that the second command prints. You get the simulated network from the pictures, which has more kinds of sensor and one that drifts. To add the live networks, run the second command again with `--live` at the end.

**Without a database,** the web app can run on recorded answers from the simulated network: `./tasks.ps1 offline` on Windows, or `make offline`. Sign in as `demo@example.com` with the password `recorded`.

**To use a real language model,** copy `.env.example` to `.env` and set `LLM_PROVIDER` and `LLM_API_KEY`. Without one, the agent uses a small script that only understands common questions.

## What we found

The first notebook is course project I26, air-quality category prediction with K-NN. All scores come from later hours that the models never saw. The last row is from the live sensors in Hampton, the others are from the [UCI Air Quality data](https://archive.ics.uci.edu/dataset/360/air+quality).

| Question | Result |
|---|---|
| Can five cheap sensors predict the NO₂ category? | Partly. K-NN scores 0.57 macro-F1 with EPA bands, against 0.12 for always guessing the most common one. But it finds only 10% of the "High" hours. |
| Does calibration beat a simple line fit? | Yes. The error falls from 0.73 to 0.56 mg/m³ for CO, and from 100 to 59 µg/m³ for NO₂. |
| Does a calibration last? | CO, yes. NO₂, no: by winter its 90% range held the true value only 64% of the time. |
| Does recalibrating every month help? | For NO₂, yes. The error halves to 31 µg/m³, and the range holds 88% of the time. |
| Does it also work in today's air? | In Hampton, yes. Over four test periods, one of them a very polluted week in July, the PM2.5 error was 1.9 µg/m³. The sensors' own values were off by 3.4, and a line fit by 3.9. But in one of the four, the line fit was just as good. |

To repeat the last one, start the live version once, then run `uv run python scripts/hampton_scores.py --until 2026-12-23`.

## Limits

- Calibration needs some weeks beside a reference. Veridair makes that go further, but doesn't replace reference monitors.
- Our evidence for calibration comes from two real places, one in Italy in 2004 and 2005 and one in Virginia in 2026, plus simulated data.
- On the page about the world, places without any official monitor near by can't be checked. Their ranges come from cities in the same region that have one, or from the rest of the world where the region has too few.
- An uncalibrated sensor can be far off, and the pages of a network can't say how far. That is the case for every sensor in Peshawar. The page about the world gives a wide range instead, learned in other cities.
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
| [`docs/deploy.md`](docs/deploy.md) | How to put it on a public server, or only the demo on AWS Amplify |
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

Every push to `main` also updates the [live demo](https://veridair.amplify.app) by itself, within a few minutes. It doesn't wait for the tests, so try bigger changes on another branch first.

## Data

Live readings come from [AirGradient's open map](https://www.airgradient.com/map/) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Every page names the people who run the sensors. Estimates come from the [CAMS](https://atmosphere.copernicus.eu/) air model through [Open-Meteo](https://open-meteo.com/), whose free service is for non-commercial use. The foot of each page names who made the hills, streets and place names.

The notebooks download the UCI dataset on first use. It is for research only, so it is never part of the product.

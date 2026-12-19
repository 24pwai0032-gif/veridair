# Veridair: Project Specification for Claude Code

> **Verified air data, from any sensor.**
> A hardware-agnostic trust layer for low-cost air quality sensor networks: calibration, drift detection, multi-standard AQI categories, uncertainty, and AI agents for analysis and reporting.

**Owner:** Syed Hassan Tayyab (24PWAI0032), BS Artificial Intelligence, UET Peshawar
**Course brief it extends:** Project I26 "Air Quality Category Prediction" (K-NN, discretization, missing values, scaling, evaluation; Lectures L2, L5, L7)
**Spec version:** 1.0 (December 2026)

---

## 0. How to use this file with Claude Code

1. Create an empty repo, put this file at `docs/SPEC.md`.
2. Copy Section 15 into a root `CLAUDE.md`.
3. Tell Claude Code: *"Read docs/SPEC.md and CLAUDE.md. Start Phase 0. Do not start a phase until the previous phase's acceptance checks pass."*
4. Build **one phase at a time** (Section 13). Each phase has acceptance checks. Run them, then commit.

**Rule for Claude Code:** architecture first (Section 3), contracts second (Sections 5, 6, 7), code third. Never invent numbers for AQI breakpoints or legal limits. Use only values in Section 8, or values fetched from the cited official source and recorded with a `source_url`.

---

## 1. Problem and positioning

### 1.1 The gap
- Low-cost sensors (PM, NO2, CO, O3) are spreading fast because reference monitors are expensive. Their readings are biased, mainly by humidity and temperature, and they drift over months.
- Hardware vendors (Clarity, Aeroqual) calibrate only their own devices. Networks with mixed brands (PurpleAir, Sensirion, Plantower, DIY ESP32) have no neutral calibration and quality layer.
- Every country uses a different AQI scale, so the same air gets different labels in the US, EU, UK and India.
- Data is not action. Operators need "which sensors are drifting and why", "how many exceedance days did we have, and how sure are we", and a monthly report, not raw CSVs.
- Regulation is tightening: EU Directive 2024/2881 sets stricter 2030 limits, and the US EPA tightened the annual PM2.5 standard to 9.0 µg/m³ in 2024 and published performance targets for air sensors.

### 1.2 What Veridair is (and is not)
| Veridair IS | Veridair is NOT |
|---|---|
| B2B platform for organisations running sensor networks | A consumer weather/AQI app (Google and IQAir own that) |
| Brand-agnostic calibration plus drift monitoring | A hardware company |
| Multi-standard category engine with uncertainty | A street-level pollution map from satellites |
| AI analyst and report agents over the customer's own data | A medical advice tool |

### 1.3 Target users (personas)
1. **Network Operator (primary):** runs 10 to 500 sensors for a city, university or NGO. Needs data quality, drift alerts and recalibration scheduling.
2. **Environment / Compliance Officer:** needs exceedance tracking against WHO and EU or national limits, plus monthly reports.
3. **Data Scientist / Researcher:** wants calibrated exports, model cards and an API.
4. **Public Viewer (secondary):** sees a public status page with category and plain-language guidance in their language.

---

## 2. Scope

### 2.1 MVP feature list
- **F1 Ingestion:** upload CSV, or connect OpenAQ locations; a generic sensor schema.
- **F2 Cleaning:** sentinel handling (UCI uses -200), gap detection, interpolation rules, outlier flags.
- **F3 Category Engine:** multi-standard banding from YAML configs (US EPA 2024, WHO 2021 AQG, plus "course bands" Low/Medium/High). EU EAQI, UK DAQI and India NAQI are added as configs once they have been verified (see Section 8).
- **F4 Classifier:** K-NN baseline (the graded core) vs LightGBM, with a time-based split, macro-F1, confusion matrix and SHAP.
- **F5 Calibration:** per-sensor model mapping raw signal plus temperature and humidity to the reference value; a model card per sensor.
- **F6 Drift Monitor:** rolling error vs reference, plus statistical drift on inputs; "recalibrate" alerts.
- **F7 Uncertainty:** conformal intervals for calibrated values and conformal prediction sets for categories (MAPIE v1).
- **F8 Compliance View:** exceedance days vs selected standard, with a confidence range.
- **F9 Agents:** (a) Analyst agent (Q&A over the network via tools), (b) Report agent (monthly PDF), (c) Advisory endpoint (persona guidance, multilingual).
- **F10 Dashboard:** fast, polished web UI (Section 9).

### 2.2 Non-goals for the MVP
Billing, SSO, mobile apps, satellite fusion, real-time streaming under 1 minute, hardware provisioning.

---

## 3. Architecture (design this first)

### 3.1 Principles
1. **Contracts before code:** OpenAPI schema and DB schema are written and reviewed before implementation.
2. **ML is a library, not a script:** `packages/veridair_ml` is importable and unit tested; notebooks only call it.
3. **Async everywhere on the request path:** heavy work (training, calibration, reports) runs in a worker; the API returns a job id and streams progress.
4. **Multi-tenant from day one:** every row carries `workspace_id`; every query is scoped.
5. **Config over code** for standards and thresholds (YAML plus tests).
6. **Agents call tools, never raw SQL on write paths.** Read-only DB role for any text-to-SQL.

### 3.2 System diagram

```mermaid
flowchart LR
  subgraph Client
    W[Next.js Web App]
  end
  subgraph Edge
    GW[FastAPI Gateway<br/>auth, rate limit, OpenAPI]
  end
  subgraph Core
    API[API Service<br/>REST + SSE]
    WK[Worker<br/>arq jobs]
    AG[Agent Service<br/>LangGraph]
    SCH[Scheduler<br/>ingest + drift checks]
  end
  subgraph Data
    PG[(Postgres + TimescaleDB)]
    RD[(Redis<br/>cache, queue, pub/sub)]
    OBJ[(Object store<br/>models, reports)]
    MLF[MLflow<br/>tracking + registry]
    VEC[(pgvector<br/>RAG docs)]
  end
  subgraph External
    OAQ[OpenAQ v3 API]
    OM[Open-Meteo API]
    LLM[LLM provider]
  end

  W -->|HTTPS JSON / SSE| GW --> API
  API --> PG
  API --> RD
  API -->|enqueue| RD --> WK
  WK --> PG
  WK --> MLF
  WK --> OBJ
  SCH --> RD
  WK --> OAQ
  WK --> OM
  API --> AG
  AG --> LLM
  AG -->|tool calls| API
  AG --> VEC
  RD -->|progress events| API -->|SSE| W
```

### 3.3 Components
| Component | Tech | Responsibility |
|---|---|---|
| Web | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui, TanStack Query, ECharts, MapLibre GL, Motion | UI, client cache, optimistic updates, streaming |
| API | FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic | REST, auth, validation, SSE progress, OpenAPI |
| Worker | arq (Redis-based async jobs) | Ingestion, cleaning, training, calibration, drift, reports |
| Scheduler | arq cron | Hourly ingest, daily drift check, monthly report |
| Agent service | LangGraph, provider-agnostic LLM client (Anthropic or OpenAI or Groq) | Analyst, Report, Advisory agents |
| ML package | pandas, numpy, scikit-learn, LightGBM, MAPIE (v1 API), SHAP, Evidently | All modelling logic |
| DB | PostgreSQL 16 with TimescaleDB and pgvector | Time series, metadata, embeddings |
| Cache/queue | Redis | Query cache, job queue, pub/sub for progress |
| Tracking | MLflow | Experiments, model registry, model cards |
| Storage | Local `./data/objects` in dev, S3-compatible (Azure Blob or MinIO) in prod | Model artefacts, PDFs |
| Deploy | Docker Compose (dev), Azure Container Apps (prod), GitHub Actions CI | |

### 3.4 Request flows

**A. Upload and calibrate**
1. User uploads CSV → `POST /v1/datasets` → file stored, `ingest_job` enqueued → returns `{job_id}`.
2. UI subscribes `GET /v1/jobs/{id}/events` (SSE) and shows a live progress bar.
3. Worker parses → cleans → writes `readings` hypertable → emits progress.
4. User clicks "Calibrate" → `POST /v1/sensors/{id}/calibrations` → worker trains, logs to MLflow, stores model card → SSE "done" → UI swaps in calibrated series.

**B. Dashboard read**
`GET /v1/sensors/{id}/series?from&to&resolution=auto` → API picks raw, 1-hour or 1-day continuous aggregate based on range (Timescale) → Redis cache 60 s → JSON with at most about 2,000 points (server-side downsampling with LTTB).

**C. Agent question**
`POST /v1/agent/chat` (SSE) → LangGraph plans → calls tools (`get_drift_report`, `get_series_stats`, `explain_calibration`, `query_readonly`) → streams tokens plus tool-call chips to UI.

### 3.5 Repo structure
```
veridair/
├─ CLAUDE.md
├─ docs/ SPEC.md, ADR/ (architecture decision records), api.md
├─ docker-compose.yml
├─ .github/workflows/ci.yml
├─ apps/
│  ├─ web/                 # Next.js
│  │  ├─ app/(marketing)/  # landing, public status page
│  │  ├─ app/(app)/        # authenticated dashboard
│  │  ├─ components/ui/    # shadcn primitives
│  │  ├─ components/charts/
│  │  ├─ lib/api/          # generated TS client from OpenAPI
│  │  └─ styles/tokens.css
│  ├─ api/                 # FastAPI
│  │  ├─ veridair_api/
│  │  │  ├─ main.py
│  │  │  ├─ routers/
│  │  │  ├─ schemas/       # Pydantic models (source of truth for OpenAPI)
│  │  │  ├─ db/ models.py, session.py
│  │  │  ├─ services/
│  │  │  └─ sse.py
│  │  └─ alembic/
│  ├─ worker/              # arq jobs, imports veridair_ml
│  └─ agents/              # LangGraph graphs, tools, prompts, RAG ingest
├─ packages/
│  └─ veridair_ml/
│     ├─ io/ uci.py, openaq.py, openmeteo.py, schema.py
│     ├─ cleaning.py
│     ├─ standards/ engine.py, configs/*.yaml
│     ├─ features.py
│     ├─ classify.py       # KNN + LightGBM
│     ├─ calibrate.py
│     ├─ drift.py
│     ├─ uncertainty.py    # MAPIE wrappers
│     ├─ explain.py        # SHAP
│     └─ evaluate.py
├─ notebooks/
│  ├─ 01_course_core_knn.ipynb   # the graded I26 deliverable
│  ├─ 02_calibration.ipynb
│  └─ 03_drift_uncertainty.ipynb
└─ tests/ (unit, integration, e2e)
```

### 3.6 Architecture Decision Records to write first (docs/ADR)
- ADR-001 TimescaleDB vs plain Postgres (choose Timescale: continuous aggregates make charts fast).
- ADR-002 arq vs Celery (choose arq: async-native, light).
- ADR-003 Time-based splits only (no random splits on time series).
- ADR-004 Standards as YAML with verification metadata.
- ADR-005 LLM provider abstraction plus read-only SQL role.

---

## 4. Data sources and licensing (read carefully)

| Source | Use | Licence / access notes |
|---|---|---|
| **UCI Air Quality (id 360)** | Course core, calibration and drift research demo | 9,358 hourly rows, Mar 2004 to Feb 2005, Italian city, 5 metal-oxide sensors plus co-located reference analyzer. Missing = **-200**. **Research use only; commercial use excluded.** Use it only for the course and research notebooks, never ship it inside the commercial product or train production models on it. |
| **OpenAQ API v3** | Live global reference and low-cost sensor data for the product demo | Requires free API key in header `X-API-Key`. Endpoints: `/v3/locations`, `/v3/locations/{id}/sensors`, `/v3/sensors/{id}/hours`, `/v3/sensors/{id}/measurements`. Each upstream provider has its own licence; store `license` per location and show attribution. |
| **Open-Meteo** (Weather + Air Quality API) | Temperature, humidity and CAMS forecast features | No key. Free tier is **non-commercial**; a commercial launch needs their paid plan. CAMS global grid is about 45 km. |
| **Customer data** | Production | Customer owns it; workspace-isolated. |

**UCI columns:** `Date, Time, CO(GT), PT08.S1(CO), NMHC(GT), C6H6(GT), PT08.S2(NMHC), NOx(GT), PT08.S3(NOx), NO2(GT), PT08.S4(NO2), PT08.S5(O3), T, RH, AH`. Note the decimal comma and `;` separator in the CSV version; prefer the `ucimlrepo` package or the xlsx. **There is no PM2.5 in UCI.** The course target uses CO or NO2.

---

## 5. Data model (Postgres + Timescale)

```sql
-- tenancy
workspaces(id uuid pk, name text, created_at timestamptz)
users(id uuid pk, email citext unique, name text, password_hash text, created_at)
memberships(user_id fk, workspace_id fk, role text check (role in ('owner','editor','viewer')), pk(user_id, workspace_id))
api_keys(id uuid pk, workspace_id fk, hash text, label text, created_at, revoked_at)

-- network
sites(id uuid pk, workspace_id fk, name text, lat double, lon double, timezone text, is_reference bool default false)
sensors(id uuid pk, workspace_id fk, site_id fk, vendor text, model text, pollutant text,  -- 'pm25','no2','co','o3'
        unit text, external_ref jsonb, status text default 'active', created_at)

-- time series (hypertable on ts)
readings(ts timestamptz, sensor_id uuid, value double precision, raw_value double precision,
         temp_c double precision, rh_pct double precision,
         quality_flag smallint default 0,   -- 0 ok, 1 interpolated, 2 outlier, 3 missing
         primary key (sensor_id, ts))
-- SELECT create_hypertable('readings','ts');
-- continuous aggregates: readings_1h, readings_1d (avg, min, max, count)

calibrated_readings(ts, sensor_id, value, lo, hi, calibration_id, primary key (sensor_id, ts))  -- hypertable

-- ML
calibrations(id uuid pk, sensor_id fk, reference_sensor_id fk, algorithm text, mlflow_run_id text,
             metrics jsonb, features jsonb, trained_from timestamptz, trained_to timestamptz,
             status text, created_at)
drift_events(id uuid pk, sensor_id fk, detected_at timestamptz, kind text,  -- 'error_drift','input_drift'
             score double, threshold double, details jsonb, acknowledged_by uuid null)
standards(code text pk, name text, version text, source_url text, verified bool, config jsonb)

-- jobs, reports, agents
jobs(id uuid pk, workspace_id fk, kind text, status text, progress real, message text, result jsonb, created_at, finished_at)
reports(id uuid pk, workspace_id fk, period_start date, period_end date, object_key text, created_at)
agent_threads(id uuid pk, workspace_id fk, user_id fk, title text, created_at)
agent_messages(id uuid pk, thread_id fk, role text, content jsonb, created_at)
rag_chunks(id uuid pk, source text, url text, chunk text, embedding vector(1024))
```

Indexes: `(workspace_id)` on every tenant table; Timescale handles `(sensor_id, ts)`.
A read-only DB role `veridair_ro` gets SELECT on views `v_sensor_summary`, `v_drift_events`, `v_exceedances` only.

---

## 6. API contract (v1)

All endpoints are prefixed with `/v1`. Auth: session cookie (web) or `Authorization: Bearer <api_key>`. Errors use RFC 7807 problem+json.

| Method | Path | Purpose |
|---|---|---|
| POST | /auth/register, /auth/login, /auth/logout | Session auth |
| GET | /me | Current user and workspaces |
| GET/POST | /sites | List / create sites |
| GET/POST | /sensors | List / create sensors |
| GET | /sensors/{id} | Detail incl. latest reading, status, active calibration |
| GET | /sensors/{id}/series?from&to&resolution=auto\|raw\|1h\|1d&calibrated=bool | Downsampled series (at most 2,000 points, LTTB) |
| POST | /datasets | Upload CSV (multipart); returns `{job_id}` |
| POST | /connectors/openaq | Link OpenAQ location ids; schedules ingest |
| POST | /sensors/{id}/calibrations | Train calibration vs reference sensor; returns `{job_id}` |
| GET | /calibrations/{id} | Metrics, model card, SHAP summary |
| GET | /drift?sensor_id&from&to | Drift events |
| POST | /drift/{id}/ack | Acknowledge |
| GET | /standards | Available standards |
| POST | /categorize | Body: `{standard, pollutant, values[], averaging}` → categories plus conformal sets |
| GET | /compliance?standard&from&to | Exceedance days per site with confidence range |
| POST | /models/classifier/train | Train K-NN and LightGBM on selected data; returns `{job_id}` |
| GET | /models/classifier/{run_id} | Metrics, confusion matrix, per-class F1 |
| GET | /jobs/{id} | Job status |
| GET | /jobs/{id}/events | **SSE** progress stream |
| POST | /agent/chat | **SSE** stream of tokens and tool events |
| POST | /reports | Generate monthly report; returns `{job_id}` |
| GET | /reports/{id}/download | Signed URL |
| GET | /public/{workspace_slug}/status | Public status page data (no auth) |

The frontend TS client is **generated** from OpenAPI (`openapi-typescript` + `openapi-fetch`). Never hand-write fetch types.

---

## 7. ML specification

### 7.1 Cleaning (`cleaning.py`)
- Replace sentinel values (`-200` for UCI) with NaN **before anything else**.
- Drop columns with more than 80% missing (UCI `NMHC(GT)` is mostly missing). Document it.
- Gaps of 3 hours or less: time interpolation (`flag=1`). Longer gaps: leave NaN, exclude from training windows.
- Outliers: rolling median ± 5×MAD per sensor (`flag=2`); keep, don't delete.
- Build datetime index in local time; add `hour`, `dow`, `month`, cyclic encodings.

### 7.2 Course core: K-NN category classifier (`classify.py`, notebook 01)
**This is the graded I26 deliverable. Keep it clean and fully reproducible.**
- **Target:** NO2(GT) hourly (µg/m³) → convert to ppb (× 0.5319 at 25 °C) → banded.
- **Two band definitions, both documented:**
  1. *Standard-derived:* EPA NO2 1-hour categories (Section 8), collapsed to 3 classes: Low = Good, Medium = Moderate, High = Unhealthy for Sensitive Groups or worse.
  2. *Data-driven:* tertiles of the **training** period only (no leakage), so the classes are balanced.
- **Features:** PT08.S1 to S5, T, RH, AH, hour and dow cyclic, lag-1 and lag-3 of sensor signals, 3-hour rolling means. **Never use any (GT) column as a feature** for the NO2 target (leakage).
- **Split:** chronological. Train Mar to Oct 2004, validation Nov to Dec 2004, test Jan to Feb 2005. Use `TimeSeriesSplit` for CV inside train.
- **Pipeline:** `SimpleImputer(median)` → `StandardScaler` → `KNeighborsClassifier`. Tune `k ∈ {3..51 odd}`, `weights ∈ {uniform, distance}`, `p ∈ {1,2}` on validation macro-F1.
- **Comparison:** LightGBM with `class_weight='balanced'`.
- **Report:** confusion matrix (normalised and counts), macro-F1, per-class precision and recall, balanced accuracy, a scaled vs unscaled K-NN ablation (shows why scaling matters, which is Lecture material), a k vs F1 curve.
- **Limitations section (required):** band choice changes the class balance; EPA NO2 bands were designed for US reporting; sensor drift over the year; missing reference periods; single site; 2004 to 2005 data.

### 7.3 Calibration (`calibrate.py`)
- Input: low-cost raw signal(s) plus T, RH (and AH if present) plus time features; target: co-located reference.
- Models: Linear (baseline), Random Forest, LightGBM. Pick by time-split validation RMSE.
- Metrics: RMSE, MAE, R², mean bias, and the EPA sensor performance target metrics where applicable (record which target applies).
- Output: model card JSON `{algorithm, features, train_window, metrics, shap_top_features, created_at}` logged to MLflow, artefact in object store.
- Generic interface: `fit_calibration(sensor_df, reference_df, config) -> CalibrationResult`.

### 7.4 Drift (`drift.py`)
- **Error drift** (when reference exists): rolling 7-day RMSE of calibrated vs reference; alert when it exceeds 1.5× the validation RMSE for 3 consecutive days.
- **Input drift** (no reference): Evidently data drift report comparing the last 14 days vs the training window on input features; alert when drift share > 0.5.
- Demo on UCI: train on Mar to May 2004, show the error growing month by month. This is the "why recalibration matters" chart.

### 7.5 Uncertainty (`uncertainty.py`)
- Use **MAPIE v1 API** (`SplitConformalRegressor`, `SplitConformalClassifier`, `.predict_interval()`, `.predict_set()`). Do not use the old `MapieRegressor` / `MapieClassifier`.
- Use a temporally later conformalization slice (after train, before test).
- Report empirical coverage on test vs target (e.g. 90%) and average interval width / set size.
- UI shows interval bands on charts and a "confidence" chip on categories (set size 1 = High confidence, 2 = Medium, 3 = Low).

### 7.6 Explainability (`explain.py`)
SHAP TreeExplainer for LightGBM; permutation importance for K-NN. Store top-10 features per model.

### 7.7 Reproducibility
`random_state=42` everywhere, pinned dependencies (`uv` lockfile), every training run logged to MLflow with data hash.

---

## 8. Standards engine (`standards/`)

YAML per standard:
```yaml
code: us_epa_2024
name: US EPA AQI (2024 PM2.5 update)
version: "2024-05-06"
source_url: https://www.epa.gov/system/files/documents/2024-02/pm-naaqs-air-quality-index-fact-sheet.pdf
verified: true
pollutants:
  pm25:
    unit: ug/m3
    averaging: 24h
    breakpoints:   # [c_low, c_high, i_low, i_high, category]
      - [0.0,   9.0,   0,   50,  good]
      - [9.1,   35.4,  51,  100, moderate]
      - [35.5,  55.4,  101, 150, usg]
      - [55.5,  125.4, 151, 200, unhealthy]
      - [125.5, 225.4, 201, 300, very_unhealthy]
      - [225.5, 325.4, 301, 500, hazardous]   # verify the upper index anchor against EPA's AQI technical assistance document
  no2:
    unit: ppb
    averaging: 1h
    breakpoints:
      - [0,    53,   0,   50,  good]
      - [54,   100,  51,  100, moderate]
      - [101,  360,  101, 150, usg]
      - [361,  649,  151, 200, unhealthy]
      - [650,  1249, 201, 300, very_unhealthy]
      - [1250, 2049, 301, 500, hazardous]
  co:
    unit: ppm
    averaging: 8h
    breakpoints:
      - [0.0,  4.4,  0,   50,  good]
      - [4.5,  9.4,  51,  100, moderate]
      - [9.5,  12.4, 101, 150, usg]
      - [12.5, 15.4, 151, 200, unhealthy]
      - [15.5, 30.4, 201, 300, very_unhealthy]
      - [30.5, 50.4, 301, 500, hazardous]
```

Also ship:
- `who_aqg_2021.yaml` (guideline thresholds, not an index): PM2.5 24h 15 µg/m³, annual 5; NO2 24h 25, annual 10; CO 24h 4 mg/m³. Used for exceedance tracking.
- `course_3band.yaml`: maps any standard's categories to Low/Medium/High.

**Add only after verifying against the official source, with `verified: true` and `source_url`:** `eu_eaqi` (the EEA revised its index bands in 2024 to reflect WHO 2021 guidelines and now uses hourly sub-indices; **do not use the old pre-2024 bands**), `uk_daqi`, `in_naqi`, `eu_2030_limits` (Directive 2024/2881 Annex I).
- A unit test loads every YAML and checks: ranges contiguous, monotonic, `source_url` present. If `verified: false`, the UI shows an "unverified standard" badge.

Unit conversions at 25 °C, 1 atm: ppb = µg/m³ × 24.45 / MW (NO2 MW 46.01, CO 28.01, O3 48.00); CO mg/m³ → ppm × 0.873.

---

## 9. UI / UX specification (must feel premium and smooth)

### 9.1 Design direction
"Scientific calm." The data is serious, so the UI should feel quiet, precise and trustworthy. Think Linear plus Vercel dashboard plus a lab instrument. Dark and light themes, dark by default for the app, light for marketing.

### 9.2 Design tokens (`styles/tokens.css`)
- **Font:** Inter (UI), JetBrains Mono (numbers, code). Use `font-variant-numeric: tabular-nums` for all metrics.
- **Type scale:** 12 / 14 / 16 / 20 / 24 / 32 / 44. Body 14 in app.
- **Radius:** 6 (inputs), 10 (cards), 14 (modals).
- **Spacing:** 4-pt grid.
- **Neutrals (dark):** bg `#0B0F14`, surface `#11161D`, surface-2 `#161C25`, border `#232B36`, text `#E6EDF3`, muted `#8B98A5`.
- **Brand:** primary `#3DD6B5` (clean-air teal), primary-hover `#2BBE9F`, accent `#7C9CFF`.
- **Category colours:** use the standard's own palette from YAML (EPA: green, yellow, orange, red, purple, maroon). Always pair colour with a text label and icon (colour-blind safe).
- **Status:** success `#3FB950`, warning `#D29922`, danger `#F85149`, info `#58A6FF`.
- Contrast: WCAG AA minimum for all text.

### 9.3 Layout
- Left sidebar (collapsible to icons): Overview, Network, Sensors, Calibration, Drift, Compliance, Agent, Reports, Settings.
- Top bar: workspace switcher, global date-range picker (persists in the URL), standard switcher, ⌘K command palette, theme toggle, user menu.
- Content max-width 1440 px, 12-column grid, responsive down to 375 px (sidebar becomes a bottom sheet).

### 9.4 Pages
1. **Overview:** KPI row (sensors online, sensors drifting, data completeness %, exceedance days this month with ± range), network map (MapLibre, sensor dots coloured by category, pulsing ring on drift), "Needs attention" list, mini sparkline per site.
2. **Sensor detail:** large time-series chart (raw vs calibrated vs reference toggles, conformal band shaded, brush to zoom, quality flags as markers), category timeline strip under the chart, calibration card (metrics, model card, SHAP bar chart), drift history.
3. **Calibration studio:** pick sensor plus reference, choose window, "Train" → live SSE progress stepper (Prepare → Train → Validate → Conformalize → Done), then a before/after scatter (raw vs reference, calibrated vs reference) with R² and RMSE deltas animated.
4. **Drift:** timeline of events, error-over-time chart with threshold line, acknowledge action with optimistic UI.
5. **Compliance:** standard selector, calendar heatmap of daily category, exceedance table with confidence range, "Explain" button that opens the agent pre-filled.
6. **Classifier lab (course page):** dataset and band selection, K-NN vs LightGBM side by side, confusion matrices, k vs F1 curve, scaled vs unscaled ablation. Exportable as PNG for the report.
7. **Agent:** chat with streaming, tool-call chips ("Queried drift events · 0.3 s"), inline mini charts returned by tools, suggested prompts, thread history.
8. **Reports:** list, generate, preview PDF in-app.
9. **Public status page:** one page per workspace: map, current category per site, plain-language advice with language switcher (EN, UR, AR, ES).
10. **Landing page (marketing):** hero ("Verified air data, from any sensor."), live demo chart, three value props (Calibrate, Monitor, Report), how-it-works diagram, CTA.

### 9.5 Smoothness requirements (non-negotiable)
- **Performance budgets:** LCP < 2.0 s, INP < 200 ms, CLS < 0.05 on the Overview page (Lighthouse, mid-tier laptop). JS on first load < 200 KB gzipped for app shell.
- **Data:** TanStack Query with `staleTime` 30 s, background refetch, request dedupe; prefetch sensor detail on row hover.
- **Charts:** ECharts with `large: true` and `progressive` rendering; never send more than 2,000 points (server-side LTTB); `dataZoom` for brushing; lazy-load chart bundles with `next/dynamic`.
- **Lists:** virtualize anything over 100 rows (TanStack Virtual).
- **Loading states:** skeletons matching final layout (no spinners on page load); progress steppers for jobs via SSE.
- **Optimistic UI** for acknowledge, rename and toggle actions, with rollback toast on error.
- **Motion:** 150 to 220 ms ease-out transitions, number count-ups on KPIs, chart line draw-in once on first view only. Respect `prefers-reduced-motion`.
- **Streaming:** agent responses stream tokens; first token target < 1.5 s.
- **Errors:** friendly empty states with a next action; toasts for transient errors; error boundary per panel so one failure never blanks a page.
- **Keyboard:** ⌘K palette, `g s` go to sensors, `/` focus search, `Esc` closes. Full focus rings.

---

## 10. Agents specification (`apps/agents`)

### 10.1 Shared
- LangGraph `StateGraph` per agent; provider-agnostic `LLMClient` interface (Anthropic, OpenAI, Groq). Model name in env.
- Tools are thin wrappers over **API service functions** (same auth scope as the user). Tool results are JSON with a `display` hint (`table`, `line_chart`, `kpi`).
- Guardrails: system prompt forbids medical diagnosis; every numeric claim must come from a tool result; responses cite tool names; max 6 tool calls per turn; token budget per turn.
- Log every run (inputs, tool calls, latency, tokens) to `agent_messages`.

### 10.2 Analyst agent
Tools: `list_sensors(filter)`, `get_series_stats(sensor_id, from, to)`, `get_drift_events(from, to)`, `get_calibration(sensor_id)`, `explain_calibration(calibration_id)`, `get_compliance(standard, from, to)`, `query_readonly(sql)` (only on the `veridair_ro` views, statement timeout 3 s, LIMIT enforced).
Example prompts: "Which sensors drifted last month and why?", "Compare calibration quality between Site A and B."

### 10.3 Report agent
Monthly job: gathers KPIs via tools, writes narrative sections (Summary, Data completeness, Calibration status, Drift, Exceedances with confidence ranges, Recommendations), renders PDF (WeasyPrint, HTML template using the same design tokens). Optional languages: EN, UR, AR, ES.

### 10.4 Advisory endpoint
Input: category, pollutant, persona (`general`, `sensitive_group`, `outdoor_worker`, `school`), language. RAG over WHO and EPA public guidance stored in `rag_chunks` (pgvector). Output: 2 to 4 short actionable lines plus source links. Never personal medical advice.

### 10.5 Agent evals (`apps/agents/evals`)
20 golden questions with expected tool calls and numeric answers from seeded data; CI fails if accuracy < 90% or any answer states a number not present in tool output.

---

## 11. Security and quality
- Passwords: argon2. Sessions: httpOnly, SameSite=Lax cookies. API keys stored hashed.
- Row-level scoping by `workspace_id` in a SQLAlchemy dependency; integration test proves cross-tenant reads fail.
- Upload limits: 50 MB, CSV only, schema validated.
- Rate limiting: 60 req/min per key (Redis).
- Secrets only via env; `.env.example` committed, `.env` gitignored.
- Lint/format: ruff + mypy (Python), ESLint + Prettier + `tsc --noEmit` (web).
- Tests: pytest (unit, ML, API), Playwright (e2e: upload → calibrate → see chart), Lighthouse CI on Overview.

---

## 12. Environment and running
`.env.example`:
```
DATABASE_URL=postgresql+asyncpg://veridair:veridair@db:5432/veridair
DATABASE_RO_URL=postgresql+asyncpg://veridair_ro:veridair_ro@db:5432/veridair
REDIS_URL=redis://redis:6379/0
MLFLOW_TRACKING_URI=http://mlflow:5000
OBJECT_STORE_PATH=./data/objects
OPENAQ_API_KEY=
LLM_PROVIDER=anthropic
LLM_MODEL=
LLM_API_KEY=
SESSION_SECRET=
NEXT_PUBLIC_API_URL=http://localhost:8000
```
`docker compose up` must start: db (timescale/timescaledb-ha with pgvector), redis, mlflow, api, worker, agents, web. `make seed` loads UCI (research mode) plus a demo OpenAQ workspace.

---

## 13. Build phases with acceptance checks

**Phase 0: Foundations (architecture)**
- Write ADR-001..005, OpenAPI skeleton (schemas only), SQL schema + Alembic migration, docker-compose, CI, repo layout.
- ✅ `docker compose up` healthy; `GET /v1/health` 200; migration creates hypertables; CI green.

**Phase 1: Course core (graded deliverable)**
- `io/uci.py`, `cleaning.py`, `standards/` (EPA + course_3band), `classify.py`, notebook 01.
- ✅ Notebook runs top-to-bottom in < 3 min; outputs confusion matrices, macro-F1 table, k vs F1 plot, scaled vs unscaled ablation, limitations section; no (GT) feature leakage test passes; time split asserted.

**Phase 2: Calibration, drift, uncertainty (ML package)**
- `calibrate.py`, `drift.py`, `uncertainty.py`, `explain.py`, notebooks 02 and 03; MLflow logging.
- ✅ Calibration beats linear baseline on test RMSE; drift chart shows month-by-month degradation on UCI; conformal coverage within ±3% of target; unit test coverage ≥ 80% for `veridair_ml`.

**Phase 3: Backend and data platform**
- Routers, services, worker jobs, SSE, OpenAQ connector, continuous aggregates, LTTB downsampling, auth and tenancy.
- ✅ Upload → ingest → calibrate works via API with SSE progress; series endpoint p95 < 150 ms for 90-day range; cross-tenant test passes; OpenAPI generated.

**Phase 4: Frontend**
- Design tokens, shell, Overview, Sensor detail, Calibration studio, Drift, Compliance, Classifier lab, public status page, landing page.
- ✅ Lighthouse budgets met (Section 9.5); Playwright e2e passes; keyboard nav works; reduced-motion respected; mobile 375 px layout clean.

**Phase 5: Agents**
- Analyst, Report, Advisory; RAG ingest; evals.
- ✅ Eval ≥ 90%; first token < 1.5 s; report PDF renders with charts; no numeric hallucination in evals.

**Phase 6: Ship**
- Azure Container Apps deploy, seeded demo workspace, README with screenshots and a 3-minute demo video script.
- ✅ Public demo URL works; fresh clone → `docker compose up` → seeded demo in < 10 min.

---

## 14. Course report mapping (I26 deliverables)
| I26 deliverable | Where in Veridair |
|---|---|
| Documented target definition | Section 7.2 bands + `course_3band.yaml` + notebook 01 |
| Clean dataset | `cleaning.py` output saved as `data/processed/uci_clean.parquet` |
| K-NN results | Notebook 01 tables + Classifier lab page |
| Confusion matrix | Notebook 01 + Classifier lab |
| Limitations | Notebook 01 final section |
| Concepts: missing values, discretization, K-NN, scaling, evaluation | Sections 7.1, 7.2, 8 |

Advanced extensions (beyond the brief): calibration, drift, conformal uncertainty, multi-standard engine, agents, full-stack product.

---

## 15. CLAUDE.md (copy to repo root)

```markdown
# Veridair: instructions for Claude Code

## Always
- Read docs/SPEC.md before any task. Follow the phase order in Section 13. Do not skip acceptance checks.
- Architecture and contracts first: update OpenAPI schemas / SQL migrations / ADRs before implementation code.
- All ML logic lives in packages/veridair_ml with unit tests. Notebooks only import from it.
- Time series: chronological splits only. Never random-split. Never use (GT) reference columns as features for a (GT) target.
- UCI data: replace -200 with NaN first. Research/course use only; never bundle UCI into production artefacts.
- AQI breakpoints and legal limits: use only values in Section 8 or values fetched from the official source with source_url and verified flag. Never guess numbers.
- MAPIE: use the v1 API (SplitConformalRegressor/Classifier, predict_interval, predict_set).
- Every tenant query is scoped by workspace_id.
- Frontend types come from the generated OpenAPI client. No hand-written API types.
- UI: follow tokens in Section 9.2. Skeletons not spinners. Respect prefers-reduced-motion. Charts never receive more than 2,000 points.
- Agents: every number in an answer must come from a tool result.

## Commands
- make dev        # docker compose up
- make test       # pytest + vitest
- make e2e        # playwright
- make lint       # ruff, mypy, eslint, tsc
- make seed       # demo data
- make notebook   # run notebooks headless (nbconvert) to verify

## Definition of done for any task
Tests pass, lint clean, types clean, acceptance check for the current phase still green, docs updated.
```

---

## 16. Pitch summary (for slides and README)
- **Problem:** low-cost sensors are everywhere but their data is biased, drifting, and labelled differently in every country.
- **Product:** Veridair calibrates any sensor brand, watches for drift, gives categories under any standard with honest confidence, and lets AI agents answer questions and write reports.
- **Who pays:** city and university sensor networks, NGOs, smart-city pilots, building and campus operators preparing for stricter EU and US rules.
- **Moat:** brand-agnostic calibration plus uncertainty plus a standards engine plus agent workflows, in one product.
- **Honest limit:** calibration still needs some co-located reference data; Veridair transfers and maintains it across a network but cannot replace reference monitors entirely.

## 17. Key references
- UCI Air Quality dataset: https://archive.ics.uci.edu/dataset/360/air+quality
- US EPA 2024 PM AQI fact sheet: https://www.epa.gov/system/files/documents/2024-02/pm-naaqs-air-quality-index-fact-sheet.pdf
- EPA Air Sensor Toolbox data tools (sensortoolkit, ASNAT): https://www.epa.gov/air-sensor-toolbox/air-sensor-data-tools
- EU Directive 2024/2881: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=OJ%3AL_202402881
- EEA revision of European AQI bands (ETC HE Report 2024/17): https://www.eionet.europa.eu/etcs/etc-he/products/etc-he-products/etc-he-reports/etc-he-report-2024-17-eeas-revision-of-the-european-air-quality-index-bands
- OpenAQ API docs: https://docs.openaq.org/
- Open-Meteo Air Quality API: https://open-meteo.com/en/docs/air-quality-api
- MAPIE v1 release notes: https://mapie.readthedocs.io/en/stable/v1_release_notes.html

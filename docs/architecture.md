# Architecture

Veridair turns raw readings from low-cost sensors into calibrated values with a known uncertainty, and tells operators which sensors to stop trusting. These diagrams describe the whole design. [What's built](#whats-built) lists what exists today.

## Context

Who uses Veridair, and which outside services it depends on.

```mermaid
flowchart LR
  operator([Network operator])
  officer([Compliance officer])
  researcher([Researcher])
  public([Public visitor])
  veridair[[Veridair]]
  openaq[(OpenAQ)]
  meteo[(Open-Meteo)]
  llm[(LLM provider)]

  operator -->|uploads data, calibrates,<br/>handles drift alerts| veridair
  officer -->|checks exceedances,<br/>downloads reports| veridair
  researcher -->|uses the API| veridair
  public -->|reads the status page| veridair
  veridair -->|hourly readings| openaq
  veridair -->|temperature, humidity| meteo
  veridair -->|questions and tool results| llm
```

## Containers

What runs, and how the parts talk to each other.

```mermaid
flowchart LR
  web[Web app<br/>Next.js]
  api[API<br/>FastAPI]
  worker[Worker and scheduler<br/>arq]
  ml[[veridair_ml<br/>Python library]]
  pg[(PostgreSQL<br/>TimescaleDB, pgvector)]
  redis[(Redis)]
  files[(Object store<br/>uploads, models, reports)]
  mlflow[MLflow]
  ext[OpenAQ, Open-Meteo]
  llm[LLM provider]

  web -->|JSON and live events| api
  api --> pg
  api -->|cache, sessions, queue| redis
  api -->|stores uploads| files
  api -->|agent turns| llm
  redis -->|jobs| worker
  worker -->|progress| redis
  worker --> pg
  worker --> files
  worker -->|logs runs| mlflow
  worker --> ext
  worker -.imports.-> ml
  api -.imports.-> ml
```

## Inside the API

Every route gets its workspace from one place, the request context. Routes never read a workspace id from the request body.

```mermaid
flowchart TB
  request[Request] --> limit[Rate limit]
  limit --> context[Request context<br/>user or API key, workspace, role]
  context --> routers[Routers]
  routers --> services[Services<br/>always take a workspace id]
  services --> models[ORM models]
  services --> standards[Standards engine]
  models --> db[(PostgreSQL)]
  routers --> queue[Job queue] --> redis[(Redis)]
  routers --> events[Live events] --> redis
  agent[Agent tools] --> services
  agent --> guard[SQL guard] --> ro[(Read-only views)]
```

## Data model

```mermaid
erDiagram
  workspaces ||--o{ memberships : has
  users ||--o{ memberships : joins
  workspaces ||--o{ api_keys : issues
  workspaces ||--o{ sites : owns
  sites ||--o{ sensors : hosts
  sensors ||--o{ readings : records
  sensors ||--o{ calibrations : "is corrected by"
  calibrations ||--o{ calibrated_readings : produces
  sensors ||--o{ drift_events : triggers
  workspaces ||--o{ jobs : runs
  jobs ||--o| datasets : ingests
  jobs ||--o| classifier_runs : trains
  workspaces ||--o{ reports : generates
  workspaces ||--o{ agent_threads : holds
  agent_threads ||--o{ agent_messages : contains

  workspaces { uuid id PK
    text slug UK
    bool public_status }
  sites { uuid id PK
    uuid workspace_id FK
    float lat
    float lon
    text license }
  sensors { uuid id PK
    uuid workspace_id FK
    uuid site_id FK
    text pollutant
    text unit
    bool is_reference }
  readings { uuid sensor_id PK
    timestamptz ts PK
    float value
    float raw_value
    smallint quality_flag }
  calibrations { uuid id PK
    uuid sensor_id FK
    uuid reference_sensor_id FK
    jsonb model_card
    text status }
  calibrated_readings { uuid sensor_id PK
    timestamptz ts PK
    float value
    float lo
    float hi }
  drift_events { uuid id PK
    uuid sensor_id FK
    text kind
    float score
    float threshold }
```

`readings` and `calibrated_readings` are hypertables. `readings_1h` and `readings_1d` are continuous aggregates of `readings`.

## Upload and calibrate

```mermaid
sequenceDiagram
  actor U as Operator
  participant W as Web app
  participant A as API
  participant R as Redis
  participant K as Worker
  participant D as PostgreSQL

  U->>W: Choose a CSV
  W->>A: POST /v1/datasets
  A->>D: Save dataset and job
  A->>R: Queue the ingest job
  A-->>W: 202 with job_id
  W->>A: GET /v1/jobs/{id}/events
  R->>K: Ingest job
  K->>K: Parse, clean, flag
  K->>D: Insert readings
  K-->>R: Progress
  R-->>A: Progress
  A-->>W: Live progress events
  U->>W: Calibrate
  W->>A: POST /v1/sensors/{id}/calibrations
  A->>R: Queue the calibration job
  R->>K: Calibration job
  K->>K: Prepare, train, validate, conformalize
  K->>D: Save the model card and calibrated readings
  K-->>W: Done, through Redis and the API
```

## Ask the analyst

```mermaid
sequenceDiagram
  actor U as Operator
  participant A as API
  participant G as Analyst agent
  participant L as LLM provider
  participant T as Tools

  U->>A: POST /v1/agent/chat
  A->>G: Question and workspace
  loop At most 6 tool calls
    G->>L: Messages and tool list
    L-->>G: Tool call
    G->>T: Run it as this user
    T-->>G: JSON result
    G-->>U: "Queried drift events"
  end
  L-->>G: Answer
  G->>G: Check each number against the tool results
  G-->>U: Streamed answer
```

## Make a report

```mermaid
sequenceDiagram
  actor U as Operator
  participant A as API
  participant K as Worker
  participant D as PostgreSQL
  participant L as LLM provider
  participant S as Object store

  U->>A: POST /v1/reports with a period and language
  A->>K: Queue the report job
  Note over K: Also runs by itself on the 1st of each month
  K->>D: Gather limits, drift, calibration, completeness
  opt A language model is set up
    K->>L: Figures only
    L-->>K: Summary
    K->>K: Check each number, or use the fixed wording
  end
  K->>S: Save the PDF
  K->>D: Save the report row
  K-->>U: Done, through Redis and the API
  U->>A: GET /v1/reports/{id}/download
  A->>S: Read the PDF
  A-->>U: PDF
```

## Life of a job

```mermaid
stateDiagram-v2
  [*] --> queued: request accepted
  queued --> running: worker picks it up
  running --> running: progress
  running --> succeeded
  running --> failed: error, with a plain message
  succeeded --> [*]
  failed --> [*]
```

## Life of a calibration

```mermaid
stateDiagram-v2
  state "calibration job" as job
  [*] --> job: operator starts it
  job --> active: best model fitted, intervals added
  job --> [*]: too little data, nothing is saved
  active --> active: new readings calibrated as they arrive
  active --> superseded: a newer calibration takes over
  superseded --> [*]
```

## Deployment

Everything runs on one server with Docker. [ADR-008](adr/008-one-server.md) gives the reasons, and [deploy.md](deploy.md) the steps.

```mermaid
flowchart TB
  user([Browser]) -->|HTTPS| caddy
  subgraph server[One server]
    caddy[Caddy<br/>HTTPS, the only open ports]
    web[web]
    api[api]
    worker[worker]
    migrate[migrate<br/>runs before each start]
    pg[(PostgreSQL with TimescaleDB)]
    redis[(Redis)]
    store[(Volume<br/>uploads, models, reports)]
  end
  github[GitHub Actions<br/>tests this same setup] -.-> server
  caddy --> web
  caddy -->|/v1| api
  api --> pg & redis & store
  worker --> pg & redis & store
  migrate --> pg
  pg & store -->|infra/backup.sh| backup[(Backup<br/>on another machine)]
```

## Draw the sky and the 3D view

What the browser does on Overview, and in which order. [ADR-010](adr/010-living-sky-and-3d.md) gives the reasons.

```mermaid
sequenceDiagram
  participant page as Page
  participant sky as Sky worker
  participant gpu as Graphics driver
  participant view as 3D view

  page->>page: Load, show text and numbers
  page->>sky: Canvas, theme and dust level
  sky->>gpu: Open WebGL, compile
  Note over sky,gpu: The slow part, off the page's thread
  sky-->>page: First sky is drawn
  page->>view: Places, values and colours
  view->>gpu: Compile in the background
  view-->>page: First frame, labels in place
  alt Graphics card, and motion is welcome
    loop While on screen
      sky->>gpu: 20 frames a second
      view->>gpu: Every frame
    end
  else No graphics card, or reduced motion
    Note over sky,view: One still picture each
  end
  page->>sky: New dust level or theme
  page->>view: Site picked or new theme
```

## What's built

| Part | State |
|---|---|
| Cleaning, standards, K-NN and LightGBM classification | Built and tested |
| Database schema, accounts, tenancy, rate limits | Built |
| Calibration, drift, uncertainty | Built and tested |
| Sensors, CSV and OpenAQ ingestion, jobs, live progress, compliance | Built and tested |
| Web app | Built and tested |
| Analyst agent, health advice, PDF reports | Built; tested with a scripted model, not yet with a real one |
| Public server setup, HTTPS, backups | Built; tested in CI, not yet on a real server |

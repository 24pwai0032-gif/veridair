# Architecture

Veridair turns raw readings from low-cost sensors into calibrated values with a known uncertainty, and tells operators which sensors to stop trusting. These diagrams describe the whole design. [What's built](#whats-built) lists what exists today. Each diagram is also a picture in [diagrams](diagrams).

## Context

Who uses Veridair, and which outside services it depends on.

```mermaid
flowchart LR
  operator([Network operator])
  officer([Compliance officer])
  researcher([Researcher])
  public([Public visitor])
  veridair[[Veridair]]
  airgradient[(AirGradient's map)]
  openaq[(OpenAQ)]
  meteo[(Open-Meteo)]
  llm[(LLM provider)]

  operator -->|uploads data or adds live sensors,<br/>calibrates, handles drift alerts| veridair
  officer -->|checks exceedances,<br/>downloads reports| veridair
  researcher -->|uses the API| veridair
  public -->|reads the status page,<br/>looks up any place| veridair
  veridair -->|live readings,<br/>every 15 minutes| airgradient
  veridair -->|hourly readings,<br/>with a key| openaq
  veridair -->|weather, place names,<br/>air model| meteo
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
  ext[AirGradient, OpenAQ,<br/>Open-Meteo]
  llm[LLM provider]

  web -->|JSON and live events| api
  web -->|any place's sensors| ext
  api --> pg
  api -->|cache, sessions, queue| redis
  api -->|stores uploads| files
  api -->|agent turns| llm
  api -->|looks for sensors| ext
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
    text license
    text attribution }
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

`readings` and `calibrated_readings` are hypertables. `readings_1h` and `readings_1d` are continuous aggregates of `readings`. Without TimescaleDB they are ordinary tables and views ([ADR-011](adr/011-live-data.md)).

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
  K->>K: Check that both clocks agree
  K->>K: Train, validate, conformalize
  K->>D: Save the model card and calibrated readings
  K-->>W: Done, through Redis and the API
```

## Live readings

Someone picks sensors on the Network page, and their last 90 days are loaded once. After that, readings arrive by themselves. [ADR-011](adr/011-live-data.md) gives the reasons.

```mermaid
sequenceDiagram
  participant M as AirGradient's map
  participant K as Worker
  participant D as PostgreSQL
  participant A as API
  participant W as Open page

  Note over K: Every 15 minutes, and once after a sleep
  K->>D: Which sensors, and how new is their last reading?
  K->>M: The last 3 hours, at most 4 requests at a time
  alt It answers
    M-->>K: 15-minute averages, hourly from official monitors
    K->>K: Name each hour by its start, clean, flag
    K->>D: Save readings, then calibrated values
  else It doesn't
    Note over K,M: Keep what is there and try again in a minute
  end
  loop Every minute
    W->>A: GET /v1/sensors
    A->>D: Newest readings
    A-->>W: Newest readings
    opt Something new
      W->>A: Load everything on the page again
    end
  end
```

## Any place in the world

What happens when somebody picks a place on the page about the world. This page works without the API and its database. [ADR-014](adr/014-any-place-in-the-world.md) gives the reasons.

```mermaid
sequenceDiagram
  actor V as Visitor
  participant P as Page /world
  participant W as Web app's server
  participant M as AirGradient's map
  participant O as Open-Meteo
  participant T as Map tiles

  V->>P: Pick a place
  par Who measures there
    P->>W: GET /api/world/place
    W->>M: Live sensors within 25 km
    W->>M: Hours of the nearest, and of others if these have gaps
    W-->>P: Sensors, eight days of hours
  and What the air model says
    P->>O: The past week and the next days, hour by hour
    O-->>P: PM2.5
  and The land, in a web worker
    P->>T: Hills
    P->>T: Water and streets
  end
  P->>P: Take the best evidence, correct it, add its range
  P-->>V: The number, what it rests on, and the sensors on the land
  opt Once, and again every half hour
    P->>W: GET /api/world/now
    W->>M: Every live sensor on Earth
    W-->>P: Lights for the globe, numbers for the table
  end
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
  Note over K: Also runs by itself on the 1st of each month,<br/>or at the next start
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
  direction LR
  state "calibration job" as job
  state "active, calibrates new readings" as active
  [*] --> job: operator starts it
  job --> active: best model fitted
  job --> [*]: too little data, or clocks that differ
  active --> superseded: a newer one takes over
  superseded --> [*]
```

## Deployment

Everything runs on one server with Docker. [ADR-008](adr/008-one-server.md) gives the reasons, and [deploy.md](deploy.md) the steps.

The live demo at [veridair.amplify.app](https://veridair.amplify.app) is only the web app, on [AWS Amplify](deploy.md#only-show-the-demo-on-aws-amplify). Its network is a recording. Only its page about the world is live.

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

## On one computer, without Docker

`live.cmd` or `./tasks.ps1 live` starts all of it, and closing the window stops it. Nothing can be reached from other computers. [ADR-011](adr/011-live-data.md) gives the reasons.

```mermaid
flowchart TB
  launcher[scripts/live.py] -.->|starts, watches and stops| parts
  browser([Browser]) -->|localhost:3000| web
  subgraph parts[One window]
    direction LR
    web[web] --> api[api and worker in one process,<br/>with a stand-in for Redis]
    api --> pg[(PostgreSQL<br/>its own files and port)]
  end
  api -->|every 15 minutes| map[(AirGradient's map)]
  api -->|models, reports| store[(data/live)]
  pg -->|readings| store
```

## Draw the valley and the 3D views

What the browser does on a page with a 3D view of its own, such as Compliance, and in which order. [ADR-010](adr/010-living-sky-and-3d.md) and [ADR-013](adr/013-the-valley-and-data-in-3d.md) give the reasons.

```mermaid
sequenceDiagram
  participant page as Page
  participant sky as Sky worker
  participant land as Land worker
  participant valley as Valley
  participant view as The page's 3D view

  page->>page: Load, show text and numbers
  page->>sky: Canvas, theme and dust level
  Note over sky: Opens WebGL, the slow part,<br/>off the page's thread
  sky-->>page: Sky is drawn. Is there a graphics card?
  page->>land: Middle of the network
  land-->>valley: Hills, water, lamps along the streets
  page->>valley: Sites, values and the PM2.5 in the air
  valley-->>page: First frame, labels in place
  page->>view: The same data as in the page's table
  view-->>page: Everything rises once, then rests
  alt Graphics card, and motion is welcome
    page->>valley: Another page: fly there
  else No graphics card, or reduced motion
    Note over sky,view: One still picture each
  end
```

## What's built

| Part | State |
|---|---|
| Cleaning, standards, K-NN and LightGBM classification | Built and tested |
| Database schema, accounts, tenancy, rate limits | Built |
| Calibration, drift, uncertainty | Built and tested |
| Sensors, CSV and OpenAQ ingestion, jobs, live progress, compliance | Built and tested |
| Live sensors from AirGradient's map, anywhere | Built; tested with recorded answers, and by hand with Peshawar, Lahore and Hampton |
| Any place in the world, with a range around its number | Built and tested. The ranges were checked at 1,296 official monitors |
| Running on one computer without Docker | Built and used on Windows. CI tests its parts on Linux |
| Web app | Built and tested |
| Analyst agent, health advice, PDF reports | Built; tested with a scripted model, not yet with a real one |
| Demo on AWS Amplify | Live. Every push to `main` updates it |
| Public server setup, HTTPS, backups | Built; tested in CI, not yet on a real server |

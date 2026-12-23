"""Initial schema: tenancy, network, time series, ML, jobs and agents.

Written as SQL because hypertables, continuous aggregates, roles and tenant-filtered views have no
Alembic operations.

A server without TimescaleDB, such as a laptop's, gets ordinary tables and views with the same names
(ADR-011), so no query in the API has to know which one it is talking to.
"""

from __future__ import annotations

from sqlalchemy import text

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

EXTENSIONS = ["timescaledb", "citext", "vector"]

TABLES = """
CREATE TABLE workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    public_status boolean NOT NULL DEFAULT false,
    -- Shown on every page and report, for example that the data is simulated.
    data_notice text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email citext NOT NULL UNIQUE,
    name text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    PRIMARY KEY (user_id, workspace_id)
);

CREATE TABLE api_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    hash text NOT NULL UNIQUE,
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE TABLE sites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    name text NOT NULL,
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
    timezone text NOT NULL DEFAULT 'UTC',
    is_reference boolean NOT NULL DEFAULT false,
    license text,
    attribution text
);

CREATE TABLE sensors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    site_id uuid NOT NULL REFERENCES sites ON DELETE CASCADE,
    name text NOT NULL,
    vendor text,
    model text,
    pollutant text NOT NULL 
        CHECK (pollutant IN ('pm25', 'no2', 'co', 'o3', 'nox', 'nmhc')),
    unit text NOT NULL CHECK (unit IN ('ug/m3', 'mg/m3', 'ppb', 'ppm', 'raw')),
    is_reference boolean NOT NULL DEFAULT false,
    external_ref jsonb,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'retired')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE readings (
    ts timestamptz NOT NULL,
    sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    value double precision,
    raw_value double precision,
    temp_c double precision,
    rh_pct double precision,
    quality_flag smallint NOT NULL DEFAULT 0 CHECK (quality_flag BETWEEN 0 AND 3),
    PRIMARY KEY (sensor_id, ts)
);

CREATE TABLE calibrations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    reference_sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    algorithm text NOT NULL,
    mlflow_run_id text,
    object_key text,
    model_card jsonb NOT NULL DEFAULT '{}',
    trained_from timestamptz,
    trained_to timestamptz,
    status text NOT NULL CHECK (status IN ('training', 'active', 'superseded', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_active_calibration ON calibrations (sensor_id) WHERE status = 'active';

CREATE TABLE calibrated_readings (
    ts timestamptz NOT NULL,
    sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    value double precision NOT NULL,
    lo double precision,
    hi double precision,
    calibration_id uuid NOT NULL REFERENCES calibrations ON DELETE CASCADE,
    PRIMARY KEY (sensor_id, ts)
);

CREATE TABLE drift_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    detected_at timestamptz NOT NULL,
    kind text NOT NULL CHECK (kind IN ('error_drift', 'input_drift')),
    score double precision NOT NULL,
    threshold double precision NOT NULL,
    details jsonb NOT NULL DEFAULT '{}',
    acknowledged_by uuid REFERENCES users ON DELETE SET NULL,
    acknowledged_at timestamptz,
    UNIQUE (sensor_id, kind, detected_at)
);

CREATE TABLE jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    kind text NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    progress real NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
    stage text,
    message text,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);

CREATE TABLE datasets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    job_id uuid REFERENCES jobs ON DELETE SET NULL,
    filename text NOT NULL,
    object_key text NOT NULL,
    sha256 text NOT NULL,
    size_bytes bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE classifier_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    job_id uuid REFERENCES jobs ON DELETE SET NULL,
    mlflow_run_id text,
    target_sensor_id uuid NOT NULL REFERENCES sensors ON DELETE CASCADE,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    period_start date NOT NULL,
    period_end date NOT NULL CHECK (period_end >= period_start),
    language text NOT NULL DEFAULT 'en',
    object_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_threads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    title text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id uuid NOT NULL REFERENCES agent_threads ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON agent_messages (thread_id, created_at);

-- Shared public guidance (WHO, EPA). It holds no customer data, so it has no workspace.
CREATE TABLE rag_chunks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source text NOT NULL,
    url text NOT NULL,
    chunk text NOT NULL,
    embedding vector(1024)
);

CREATE TABLE standards (
    code text PRIMARY KEY,
    name text NOT NULL,
    version text NOT NULL,
    source_url text NOT NULL,
    verified boolean NOT NULL,
    config jsonb NOT NULL
);
"""

TENANT_TABLES = [
    "api_keys",
    "sites",
    "sensors",
    "calibrations",
    "drift_events",
    "jobs",
    "datasets",
    "classifier_runs",
    "reports",
    "agent_threads",
]

# Weekly chunks suit hourly data: a 90-day query touches about 13 of them.
HYPERTABLES = ["readings", "calibrated_readings"]

AGGREGATES = {"1h": ("1 hour", "3 days", "30 minutes"), "1d": ("1 day", "10 days", "1 hour")}
ROLL_UP = """
SELECT sensor_id, time_bucket(INTERVAL '{bucket}', ts) AS bucket,
       avg(value) AS avg, min(value) AS min, max(value) AS max, count(value) AS n,
       max(quality_flag) AS worst_flag
FROM readings GROUP BY 1, 2
"""

# What the API uses of TimescaleDB. Roll-ups are worked out when read, so refreshing does nothing.
PLAIN_POSTGRES = """
CREATE FUNCTION time_bucket(width interval, ts timestamptz) RETURNS timestamptz
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    RETURN date_bin(width, ts, timestamptz '2000-01-03 00:00:00+00');

CREATE PROCEDURE refresh_continuous_aggregate(roll_up regclass, first timestamptz, last timestamptz)
    LANGUAGE sql AS 'SELECT 1';
"""

VIEWS = """
CREATE VIEW v_sensor_summary WITH (security_barrier) AS
SELECT s.id AS sensor_id, s.name AS sensor, si.name AS site, s.vendor, s.model, s.pollutant,
       s.unit, s.status, s.is_reference, c.algorithm AS calibration, c.created_at AS calibrated_at,
       (c.model_card -> 'metrics' ->> 'rmse')::float AS calibration_rmse,
       (SELECT max(r.ts) FROM readings r WHERE r.sensor_id = s.id) AS last_reading_at
FROM sensors s
JOIN sites si ON si.id = s.site_id
LEFT JOIN calibrations c ON c.sensor_id = s.id AND c.status = 'active'
WHERE s.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid;

CREATE VIEW v_drift_events WITH (security_barrier) AS
SELECT d.id AS drift_id, d.sensor_id, s.name AS sensor, si.name AS site, d.detected_at, d.kind,
       d.score, d.threshold, d.acknowledged_at
FROM drift_events d
JOIN sensors s ON s.id = d.sensor_id
JOIN sites si ON si.id = s.site_id
WHERE d.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid;

-- Daily means per sensor. The API applies the chosen standard, so no limit is hard-coded here.
CREATE VIEW v_exceedances WITH (security_barrier) AS
SELECT d.sensor_id, s.name AS sensor, si.name AS site, s.pollutant, s.unit, d.bucket AS day,
       d.avg AS daily_mean, d.max AS daily_max, d.n AS hours
FROM readings_1d d
JOIN sensors s ON s.id = d.sensor_id
JOIN sites si ON si.id = s.site_id
WHERE s.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid;
"""

READONLY_ROLE = """
DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'veridair_ro') THEN
        CREATE ROLE veridair_ro NOLOGIN;  -- bootstrap.py turns on login
    END IF;
END $$;
ALTER ROLE veridair_ro SET default_transaction_read_only = on;
ALTER ROLE veridair_ro SET statement_timeout = '3s';
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM veridair_ro;
GRANT USAGE ON SCHEMA public TO veridair_ro;
GRANT SELECT ON v_sensor_summary, v_drift_events, v_exceedances TO veridair_ro;
"""


def _run(script: str) -> None:
    # asyncpg prepares each statement, so a script has to be sent one statement at a time.
    body, _, block = script.partition("DO $$")
    if block:
        block, _, rest = block.partition("END $$;")
        op.execute(f"DO $${block}END $$")
        body = rest
    for statement in body.split(";\n"):
        if statement.strip():
            op.execute(statement)


def _available() -> list[str]:
    offered = set(op.get_bind().scalars(text("SELECT name FROM pg_available_extensions")))
    return [name for name in EXTENSIONS if name in offered]


def upgrade() -> None:
    found = _available()
    for extension in found:
        op.execute(f"CREATE EXTENSION IF NOT EXISTS {extension}")
    _run(TABLES if "vector" in found else TABLES.replace("vector(1024)", "real[]"))
    for table in TENANT_TABLES:
        op.execute(f"CREATE INDEX ON {table} (workspace_id)")
    if "timescaledb" in found:
        _timescale()
    else:
        _run(PLAIN_POSTGRES)
        for name, (bucket, _, _) in AGGREGATES.items():
            op.execute(f"CREATE VIEW readings_{name} AS {ROLL_UP.format(bucket=bucket)}")
    _run(VIEWS)
    _run(READONLY_ROLE)


def _timescale() -> None:
    for table in HYPERTABLES:
        op.execute(
            f"SELECT create_hypertable('{table}', 'ts', chunk_time_interval => INTERVAL '7 days')"
        )
    for name, (bucket, refresh_from, every) in AGGREGATES.items():
        op.execute(f"""
            CREATE MATERIALIZED VIEW readings_{name}
            WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
            {ROLL_UP.format(bucket=bucket)}
            WITH NO DATA
        """)
        op.execute(f"""
            SELECT add_continuous_aggregate_policy('readings_{name}',
                start_offset => INTERVAL '{refresh_from}', end_offset => INTERVAL '{bucket}',
                schedule_interval => INTERVAL '{every}')
        """)


def downgrade() -> None:
    for view in ("v_exceedances", "v_drift_events", "v_sensor_summary"):
        op.execute(f"DROP VIEW IF EXISTS {view}")
    timescale = "timescaledb" in _available()
    for name in reversed(AGGREGATES):
        kind = "MATERIALIZED VIEW" if timescale else "VIEW"
        op.execute(f"DROP {kind} IF EXISTS readings_{name}")
    if not timescale:
        op.execute("DROP FUNCTION time_bucket(interval, timestamptz)")
        op.execute("DROP PROCEDURE refresh_continuous_aggregate")
    op.execute(
        "DROP TABLE IF EXISTS standards, rag_chunks, agent_messages, agent_threads, reports, "
        "classifier_runs, datasets, jobs, drift_events, calibrated_readings, calibrations, "
        "readings, sensors, sites, api_keys, memberships, users, workspaces CASCADE"
    )

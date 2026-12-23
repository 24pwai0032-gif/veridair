from __future__ import annotations

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import create_async_engine

from veridair_api.db.models import Base


async def test_health(anonymous: AsyncClient) -> None:
    response = await anonymous.get("/health")
    assert response.status_code == 200
    assert response.json() | {"version": ""} == {
        "status": "ok",
        "database": True,
        "redis": True,
        "version": "",
    }


async def test_migration_creates_hypertables_and_aggregates(database: str) -> None:
    connection = await asyncpg.connect(database.replace("+asyncpg", ""))
    try:
        if not await connection.fetchval(
            "SELECT count(*) FROM pg_extension WHERE extname = 'timescaledb'"
        ):
            pytest.skip("This Postgres has no TimescaleDB")
        tables = await connection.fetch(
            "SELECT hypertable_name FROM timescaledb_information.hypertables"
        )
        views = await connection.fetch(
            "SELECT view_name FROM timescaledb_information.continuous_aggregates"
        )
    finally:
        await connection.close()
    assert {"readings", "calibrated_readings"} <= {r[0] for r in tables}
    assert {r[0] for r in views} == {"readings_1h", "readings_1d"}


async def test_buckets_start_at_the_same_times_everywhere(database: str) -> None:
    """TimescaleDB's own function and our stand-in for a plain Postgres have to agree."""
    connection = await asyncpg.connect(database.replace("+asyncpg", ""))
    rows = await connection.fetch("""
        SELECT time_bucket(width::interval, timestamptz '2026-12-23 17:44:59+00')
        FROM unnest(ARRAY['15 minutes', '1 hour', '6 hours', '1 day', '7 days']) AS width
    """)
    await connection.close()
    # The first of a 7-day bucket is a Monday.
    assert [f"{r[0]:%d %H:%M}" for r in rows] == [
        "23 17:30", "23 17:00", "23 12:00", "23 00:00", "21 00:00",
    ]  # fmt: skip


async def test_orm_models_match_the_migration(database: str) -> None:
    engine = create_async_engine(database)
    async with engine.connect() as connection:
        actual = await connection.run_sync(
            lambda sync: {
                table: {c["name"]: c["nullable"] for c in inspect(sync).get_columns(table)}
                for table in Base.metadata.tables
            }
        )
    await engine.dispose()
    expected = {
        name: {c.name: c.nullable for c in table.columns}
        for name, table in Base.metadata.tables.items()
    }
    assert actual == expected


async def test_readonly_role_sees_only_the_three_views(database: str) -> None:
    connection = await asyncpg.connect(database.replace("+asyncpg", ""))
    rows = await connection.fetch(
        "SELECT table_name FROM information_schema.role_table_grants WHERE grantee = 'veridair_ro'"
    )
    await connection.close()
    assert {r[0] for r in rows} == {"v_sensor_summary", "v_drift_events", "v_exceedances"}


async def test_register_login_logout(client: AsyncClient, anonymous: AsyncClient) -> None:
    me = (await client.get("/me")).json()
    assert me["workspaces"][0]["role"] == "owner"
    email = client.headers["x-test-email"]

    wrong = await anonymous.post(
        "/auth/login", json={"email": email, "password": "not the password"}
    )
    assert wrong.status_code == 401
    assert wrong.headers["content-type"] == "application/problem+json"
    right = await anonymous.post(
        "/auth/login", json={"email": email.upper(), "password": "a long enough password"}
    )
    assert right.json()["id"] == me["id"]
    cookie = right.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie

    stolen = dict(anonymous.cookies)
    await anonymous.post("/auth/logout")
    anonymous.cookies.update(stolen)
    assert (await anonymous.get("/me")).status_code == 401  # logging out ends the session itself


async def test_duplicate_email_and_weak_password(
    client: AsyncClient, anonymous: AsyncClient
) -> None:
    body = {"email": client.headers["x-test-email"], "name": "A", "workspace_name": "B"}
    taken = await anonymous.post("/auth/register", json=body | {"password": "long enough password"})
    assert taken.status_code == 409
    weak = await anonymous.post("/auth/register", json=body | {"password": "secret"})
    assert weak.status_code == 422
    assert weak.json()["errors"][0]["field"] == "password"
    assert "secret" not in weak.text


async def test_login_attempts_are_limited(anonymous: AsyncClient) -> None:
    body = {"email": "nobody@example.com", "password": "wrong"}
    codes = [(await anonymous.post("/auth/login", json=body)).status_code for _ in range(12)]
    assert codes[0] == 401
    assert 429 in codes


async def test_signed_out_requests_are_refused(anonymous: AsyncClient) -> None:
    assert (await anonymous.get("/me")).status_code == 401

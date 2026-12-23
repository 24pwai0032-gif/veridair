"""Reports on a real database: make one, read it, and the one made on the first of the month."""

from __future__ import annotations

import io
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from typing import Any

import asyncpg
import pandas as pd
import pytest
from httpx import AsyncClient

from veridair_ml import simulate

NewClient = Callable[[], Awaitable[AsyncClient]]
RunJobs = Callable[[], Awaitable[None]]
NOVEMBER = {"period_start": "2026-11-01", "period_end": "2026-11-30"}


async def fill(client: AsyncClient, run_jobs: RunJobs) -> None:
    """One site with three sensors, from early October to the end of November."""
    frame = simulate.network_csv(
        simulate.demo_sites()[:1], datetime(2026, 12, 1, tzinfo=UTC), 55, seed=3
    )
    content = frame.to_csv(index=False).encode()
    files = {"file": ("readings.csv", io.BytesIO(content), "text/csv")}
    assert (await client.post("/datasets", files=files)).status_code == 202
    await run_jobs()


@pytest.mark.usefixtures("printer")
async def test_a_report_is_made_listed_read_and_deleted(
    client: AsyncClient, new_client: NewClient, run_jobs: RunJobs
) -> None:
    await fill(client, run_jobs)
    response = await client.post("/reports", json={**NOVEMBER, "language": "ur"})
    assert response.status_code == 202, response.text
    await run_jobs()
    job = (await client.get(f"/jobs/{response.json()['job_id']}")).json()
    assert job["status"] == "succeeded", job

    (report,) = (await client.get("/reports")).json()
    assert report["id"] == job["result"]["report_id"]
    assert (report["period_end"], report["language"]) == ("2026-11-30", "ur")
    path = f"/reports/{report['id']}"
    pdf = await client.get(f"{path}/download")
    assert pdf.headers["content-type"] == "application/pdf"
    assert "veridair-2026-11-01-2026-11-30-ur.pdf" in pdf.headers["content-disposition"]
    assert pdf.content.startswith(b"%PDF-")

    stranger = await new_client()
    assert (await stranger.get("/reports")).json() == []
    assert (await stranger.get(f"{path}/download")).status_code == 404
    assert (await stranger.delete(path)).status_code == 404

    assert (await client.delete(path)).status_code == 204
    assert (await client.get(f"{path}/download")).status_code == 404
    assert (await client.get("/reports")).json() == []


@pytest.mark.parametrize(
    ("period", "reason"),
    [
        (("2026-11-30", "2026-11-01"), "after the last day"),
        (("2025-01-01", "2026-11-01"), "at most one year"),
        (("2999-01-01", "2999-01-31"), "hasn't started"),
    ],
)
async def test_periods_are_checked(
    client: AsyncClient, period: tuple[str, str], reason: str
) -> None:
    body = {"period_start": period[0], "period_end": period[1]}
    response = await client.post("/reports", json=body)
    assert response.status_code == 422
    assert reason in response.json()["detail"]


async def test_viewers_cannot_make_reports(
    client: AsyncClient, new_client: NewClient, database: str
) -> None:
    viewer = await new_client()
    workspace = (await client.get("/me")).json()["workspaces"][0]["id"]
    db = await asyncpg.connect(database.replace("+asyncpg", ""))
    await db.execute(
        "INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'viewer')",
        (await viewer.get("/me")).json()["id"],
        workspace,
    )
    await db.close()
    headers = {"X-Workspace-Id": workspace}
    assert (await viewer.get("/reports", headers=headers)).status_code == 200
    assert (await viewer.post("/reports", json=NOVEMBER, headers=headers)).status_code == 403


@pytest.mark.usefixtures("printer")
async def test_last_months_report_is_made_once(
    client: AsyncClient, new_client: NewClient, run_jobs: RunJobs
) -> None:
    from veridair_api.worker import WorkerSettings, monthly_reports

    empty = await new_client()
    await fill(client, run_jobs)
    ctx: dict[str, Any] = {}
    await WorkerSettings.on_startup(ctx)
    try:
        for _ in range(2):
            await monthly_reports(ctx, today=date(2026, 12, 1))
        (report,) = (await client.get("/reports")).json()
        assert (report["period_start"], report["period_end"]) == ("2026-11-01", "2026-11-30")
        assert report["language"] == "en"
        assert (await empty.get("/reports")).json() == []

        await client.delete(f"/reports/{report['id']}")
        await monthly_reports(ctx, today=date(2026, 12, 20))
        assert (await client.get("/reports")).json() == []
    finally:
        await WorkerSettings.on_shutdown(ctx)


async def test_the_facts_add_up(client: AsyncClient, run_jobs: RunJobs, database: str) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from veridair_api.report.facts import gather

    await fill(client, run_jobs)
    workspace = (await client.get("/me")).json()["workspaces"][0]["id"]
    engine = create_async_engine(database)
    async with AsyncSession(engine) as db:
        facts = await gather(db, workspace, date(2026, 11, 1), date(2026, 11, 30))
    await engine.dispose()
    print(facts)
    assert (facts.sensors, facts.reference) == (4, 2)
    assert len(facts.uncalibrated) == 2
    assert facts.completeness is not None
    assert 0.8 < facts.completeness <= 1
    assert all(0 <= r.share <= 1 for r in facts.received)
    assert all(r.days_over <= r.days_measured <= 30 for r in facts.limits)
    assert {d.month for d, _ in facts.chart} == {11}
    response = await client.get(
        "/compliance", params={"from": "2026-11-01T00:00:00Z", "to": "2026-12-01T00:00:00Z"}
    )
    rows = response.json()["rows"]
    assert facts.days_over == sum(r["exceedance_days"] for r in rows)
    assert pd.Series([r.days_over for r in facts.limits]).is_monotonic_decreasing

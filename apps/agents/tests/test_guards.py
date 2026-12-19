"""The two guards: which SQL may run, and which numbers may be shown."""

from __future__ import annotations

import pytest

from veridair_agents.grounding import Grounding, split_sentences
from veridair_agents.sql_guard import MAX_ROWS, UnsafeQuery, check


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM v_sensor_summary",
        "select site, count(*) from v_drift_events group by site order by 2 desc limit 5;",
        "SELECT date_trunc('week', day) w, round(avg(daily_mean)::numeric, 1) FROM v_exceedances "
        "WHERE day > now() - interval '30 days' GROUP BY 1",
        "WITH worst AS (SELECT sensor, max(daily_mean) m FROM v_exceedances GROUP BY 1) "
        "SELECT w.sensor, w.m, s.site FROM worst w JOIN v_sensor_summary s USING (sensor)",
        "SELECT sensor FROM v_sensor_summary UNION SELECT sensor FROM v_drift_events",
        "SELECT CASE WHEN score > threshold THEN 'over' ELSE 'under' END FROM v_drift_events",
    ],
)
def test_useful_queries_run(sql: str) -> None:
    assert check(sql).endswith(f"LIMIT {MAX_ROWS}")


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM readings",
        "SELECT * FROM users",
        "SELECT * FROM public.v_sensor_summary",
        "SELECT * FROM pg_catalog.pg_roles",
        "SELECT * FROM information_schema.tables",
        "SELECT * FROM v_sensor_summary; DROP TABLE users",
        "SELECT * FROM v_sensor_summary WHERE sensor IN (SELECT email FROM users)",
        "SELECT set_config('app.workspace_id', '00000000-0000-0000-0000-000000000000', false)",
        "SELECT (SELECT set_config('app.workspace_id', 'x', true)) FROM v_sensor_summary",
        "SELECT current_setting('app.workspace_id')",
        "SELECT pg_sleep(60) FROM v_sensor_summary",
        "SELECT * FROM pg_sleep(60)",
        "SELECT * FROM generate_series(1, 1000000000)",
        "SELECT pg_read_file('/etc/passwd')",
        "SELECT current_user",
        "SELECT 'users'::regclass",
        "SELECT * INTO copied FROM v_sensor_summary",
        "SELECT * FROM v_sensor_summary FOR UPDATE",
        "WITH gone AS (DELETE FROM sensors RETURNING *) SELECT * FROM gone",
        "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t) SELECT * FROM t",
        "WITH v_sensor_summary AS (SELECT 1 AS x) SELECT * FROM v_sensor_summary",
        "INSERT INTO v_sensor_summary VALUES (1)",
        "UPDATE sensors SET name = 'x'",
        "COPY v_sensor_summary TO '/tmp/x'",
        "SET app.workspace_id = 'x'",
        "EXPLAIN ANALYZE SELECT * FROM v_sensor_summary",
        "SELECT repeat('x', 1000000000) FROM v_sensor_summary",
        "SELECT * FROM v_sensor_summary WHERE sensor = $1",
        "not sql at all",
        "",
    ],
)
def test_everything_else_is_refused(sql: str) -> None:
    with pytest.raises(UnsafeQuery):
        check(sql)


def test_comments_and_hidden_text_are_dropped() -> None:
    safe = check("SELECT sensor /* ; DROP TABLE users */ FROM v_sensor_summary -- LIMIT 1")
    assert "LIMIT 1\n" not in safe
    assert safe.count(";") == 0 or "*/" in safe  # a comment can't end the statement


RESULT = {
    "events": [
        {"sensor": "Ring road PM-02", "bias": -5.234, "detected_at": "2026-12-03T00:00:00Z"},
        {"sensor": "Campus NO2-01", "bias": 2.6, "detected_at": "2026-11-20T00:00:00Z"},
    ],
    "coverage": 0.913,
    "hours": 2983,
}


@pytest.fixture
def grounding() -> Grounding:
    known = Grounding("What happened in the last 30 days?")
    known.add(RESULT)
    return known


@pytest.mark.parametrize(
    "sentence",
    [
        "Ring road PM-02 drifted on 3 December 2026.",
        "It reads 5.2 µg/m³ too low, or about 5.23.",
        "There were 2 events in the last 30 days.",
        "The range held the true PM2.5 value 91% of the time, or 91.3 percent.",
        "Campus NO2-01 was flagged on 2026-11-20, then again on Dec 3.",
        "1. Check the sensor.\n2. Recalibrate it.\n",
        "It covers 2,983 hours.",
        "Nothing needs a number here.",
    ],
)
def test_supported_numbers_pass(grounding: Grounding, sentence: str) -> None:
    assert grounding.unsupported(sentence) == []


@pytest.mark.parametrize(
    ("sentence", "wrong"),
    [
        ("It reads 5.3 µg/m³ too low.", "5.3"),
        ("There were 3 events.", "3"),  # 2.6 rounds to 3, but a count has to be exact
        ("It drifted on 4 December 2026.", "2026-12-4"),
        ("It drifted on 2025-12-03.", "2025-12-3"),
        ("It held 95% of the time.", "95%"),
        ("It covers 3,000 hours.", "3,000"),
        ("Ring road PM-07 drifted 14 times.", "14"),
    ],
)
def test_made_up_numbers_are_caught(grounding: Grounding, sentence: str, wrong: str) -> None:
    assert wrong in grounding.unsupported(sentence)


def test_sentences_split_without_losing_text() -> None:
    done, rest = split_sentences("It reads 2.5 low. Check it!\n- One\n- Two")
    assert done == ["It reads 2.5 low. ", "Check it!\n", "- One\n"]
    assert rest == "- Two"
    assert split_sentences("Wait. ") == ([], "Wait. ")

"""The launcher's own database (scripts/live.py). It needs PostgreSQL's programs, not a server."""

from __future__ import annotations

import asyncio
import importlib.util
import os
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import asyncpg
import pytest

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="module")
def live() -> ModuleType:
    spec = importlib.util.spec_from_file_location("live_launcher", ROOT / "scripts" / "live.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def make(live: ModuleType, tmp_path: Path) -> Iterator[Any]:
    """Make the launcher's database in a folder of this test, and stop it afterwards."""
    try:
        live.find_postgres(tmp_path / "pg")
    except live.Stopped as problem:
        if os.environ.get("VERIDAIR_REQUIRE_DB"):
            raise
        pytest.skip(str(problem))
    yield lambda: live.Database(tmp_path)
    live.Database(tmp_path).stop()


def ask(database: Any, *statements: str) -> Any:
    async def run() -> Any:
        connection = await asyncpg.connect(database.urls()["DATABASE_URL"].replace("+asyncpg", ""))
        try:
            return [await connection.fetchval(statement) for statement in statements][-1]
        finally:
            await connection.close()

    return asyncio.run(run())


def test_its_database_keeps_its_data_and_is_found_again(make: Any, tmp_path: Path) -> None:
    (tmp_path / "pg.new").mkdir()  # what an interrupted first start leaves behind
    first = make()
    first.start()
    ask(first, "CREATE TABLE note (n int)", "INSERT INTO note VALUES (7)")
    assert ask(first, "SHOW listen_addresses") == "127.0.0.1"

    # A window that was closed the hard way leaves the server running. The next start uses it.
    second = make()
    second.start()
    assert second.port == first.port
    assert second.server is None

    second.stop()
    assert not (tmp_path / "pg" / "postmaster.pid").exists()
    third = make()
    third.start()
    assert ask(third, "SELECT n FROM note") == 7


def test_files_of_another_version_are_left_alone(live: ModuleType, tmp_path: Path) -> None:
    (tmp_path / "PG_VERSION").write_text("9\n")
    with pytest.raises(live.Stopped, match="made by PostgreSQL 9"):
        live.find_postgres(tmp_path)


def test_a_missing_postgres_is_explained(
    live: ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(live, "installed", lambda: iter([tmp_path]))
    with pytest.raises(live.Stopped, match=r"PostgreSQL 14 or newer.*postgresql\.org"):
        live.find_postgres(tmp_path / "pg")

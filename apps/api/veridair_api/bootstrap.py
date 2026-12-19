"""Run after every migration: set up the read-only role's login and publish the standards."""

from __future__ import annotations

import asyncio
import json

from sqlalchemy import make_url, text
from sqlalchemy.ext.asyncio import create_async_engine

from veridair_ml.standards import list_standards, load_standard

from .settings import get_settings


async def main() -> None:
    settings = get_settings()
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        if settings.database_ro_url:
            password = make_url(settings.database_ro_url).password
            # ALTER ROLE takes no bind parameters, so Postgres does the quoting.
            statement = await connection.scalar(
                text("SELECT format('ALTER ROLE veridair_ro LOGIN PASSWORD %L', cast(:p AS text))"),
                {"p": password},
            )
            await connection.exec_driver_sql(str(statement))
            # The migration sets these too, but a backup doesn't include a role's settings.
            await connection.exec_driver_sql(
                "ALTER ROLE veridair_ro SET default_transaction_read_only = on"
            )
            await connection.exec_driver_sql("ALTER ROLE veridair_ro SET statement_timeout = '3s'")
        for code in list_standards():
            standard = load_standard(code)
            await connection.execute(
                text("""
                    INSERT INTO standards (code, name, version, source_url, verified, config)
                    VALUES (:code, :name, :version, :url, :verified, cast(:config AS jsonb))
                    ON CONFLICT (code) DO UPDATE SET name = excluded.name,
                        version = excluded.version, source_url = excluded.source_url,
                        verified = excluded.verified, config = excluded.config
                """),
                {
                    "code": code,
                    "name": standard.name,
                    "version": standard.version,
                    "url": str(standard.source_url),
                    "verified": standard.verified,
                    "config": json.dumps(standard.model_dump(mode="json")),
                },
            )
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())

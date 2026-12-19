"""ORM models. The migration owns the schema; a test checks that the two agree."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import BigInteger, DateTime, Double, ForeignKey, SmallInteger, Text, text
from sqlalchemy.dialects.postgresql import CITEXT, JSONB, REAL
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

NOW = text("now()")
NEW_ID = text("gen_random_uuid()")


class Base(DeclarativeBase):
    type_annotation_map = {  # noqa: RUF012
        str: Text,
        float: Double,
        datetime: DateTime(timezone=True),
        dict[str, Any]: JSONB,
    }


class WithId:
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=NEW_ID)


class Tenant(WithId):
    workspace_id: Mapped[UUID] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )


class Workspace(WithId, Base):
    __tablename__ = "workspaces"
    name: Mapped[str]
    slug: Mapped[str] = mapped_column(unique=True)
    public_status: Mapped[bool] = mapped_column(server_default=text("false"))
    data_notice: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class User(WithId, Base):
    __tablename__ = "users"
    email: Mapped[str] = mapped_column(CITEXT, unique=True)
    name: Mapped[str]
    password_hash: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class Membership(Base):
    __tablename__ = "memberships"
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    workspace_id: Mapped[UUID] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str]


class ApiKey(Tenant, Base):
    __tablename__ = "api_keys"
    hash: Mapped[str] = mapped_column(unique=True)
    label: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)
    revoked_at: Mapped[datetime | None]


class Site(Tenant, Base):
    __tablename__ = "sites"
    name: Mapped[str]
    lat: Mapped[float]
    lon: Mapped[float]
    timezone: Mapped[str] = mapped_column(server_default="UTC")
    is_reference: Mapped[bool] = mapped_column(server_default=text("false"))
    license: Mapped[str | None]
    attribution: Mapped[str | None]


class Sensor(Tenant, Base):
    __tablename__ = "sensors"
    site_id: Mapped[UUID] = mapped_column(ForeignKey("sites.id", ondelete="CASCADE"))
    name: Mapped[str]
    vendor: Mapped[str | None]
    model: Mapped[str | None]
    pollutant: Mapped[str]
    unit: Mapped[str]
    is_reference: Mapped[bool] = mapped_column(server_default=text("false"))
    external_ref: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(server_default="active")
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class Reading(Base):
    __tablename__ = "readings"
    sensor_id: Mapped[UUID] = mapped_column(
        ForeignKey("sensors.id", ondelete="CASCADE"), primary_key=True
    )
    ts: Mapped[datetime] = mapped_column(primary_key=True)
    value: Mapped[float | None]
    raw_value: Mapped[float | None]
    temp_c: Mapped[float | None]
    rh_pct: Mapped[float | None]
    quality_flag: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))


class Calibration(Tenant, Base):
    __tablename__ = "calibrations"
    sensor_id: Mapped[UUID] = mapped_column(ForeignKey("sensors.id", ondelete="CASCADE"))
    reference_sensor_id: Mapped[UUID] = mapped_column(ForeignKey("sensors.id", ondelete="CASCADE"))
    algorithm: Mapped[str]
    mlflow_run_id: Mapped[str | None]
    object_key: Mapped[str | None]
    model_card: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'"))
    trained_from: Mapped[datetime | None]
    trained_to: Mapped[datetime | None]
    status: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class CalibratedReading(Base):
    __tablename__ = "calibrated_readings"
    sensor_id: Mapped[UUID] = mapped_column(
        ForeignKey("sensors.id", ondelete="CASCADE"), primary_key=True
    )
    ts: Mapped[datetime] = mapped_column(primary_key=True)
    value: Mapped[float]
    lo: Mapped[float | None]
    hi: Mapped[float | None]
    calibration_id: Mapped[UUID] = mapped_column(ForeignKey("calibrations.id", ondelete="CASCADE"))


class DriftEvent(Tenant, Base):
    __tablename__ = "drift_events"
    sensor_id: Mapped[UUID] = mapped_column(ForeignKey("sensors.id", ondelete="CASCADE"))
    detected_at: Mapped[datetime]
    kind: Mapped[str]
    score: Mapped[float]
    threshold: Mapped[float]
    details: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'"))
    acknowledged_by: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    acknowledged_at: Mapped[datetime | None]


class Job(Tenant, Base):
    __tablename__ = "jobs"
    kind: Mapped[str]
    status: Mapped[str] = mapped_column(server_default="queued")
    progress: Mapped[float] = mapped_column(REAL, server_default=text("0"))
    stage: Mapped[str | None]
    message: Mapped[str | None]
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)
    finished_at: Mapped[datetime | None]


class Dataset(Tenant, Base):
    __tablename__ = "datasets"
    job_id: Mapped[UUID | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    filename: Mapped[str]
    object_key: Mapped[str]
    sha256: Mapped[str]
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class ClassifierRun(Tenant, Base):
    __tablename__ = "classifier_runs"
    job_id: Mapped[UUID | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    mlflow_run_id: Mapped[str | None]
    target_sensor_id: Mapped[UUID] = mapped_column(ForeignKey("sensors.id", ondelete="CASCADE"))
    result: Mapped[dict[str, Any]]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class Report(Tenant, Base):
    __tablename__ = "reports"
    period_start: Mapped[date]
    period_end: Mapped[date]
    language: Mapped[str] = mapped_column(server_default="en")
    object_key: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class AgentThread(Tenant, Base):
    __tablename__ = "agent_threads"
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    title: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)


class AgentMessage(WithId, Base):
    __tablename__ = "agent_messages"
    thread_id: Mapped[UUID] = mapped_column(ForeignKey("agent_threads.id", ondelete="CASCADE"))
    role: Mapped[str]
    content: Mapped[dict[str, Any]]
    created_at: Mapped[datetime] = mapped_column(server_default=NOW)

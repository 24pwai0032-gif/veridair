"""Request and response models. These are the source of truth for the OpenAPI contract."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import available_timezones

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    RootModel,
    StringConstraints,
)

from veridair_ml.calibrate import ModelCard
from veridair_ml.evaluate import ClassificationReport

# Standards cover the first four. NOx and NMHC are only used as extra signals for calibration.
Pollutant = Literal["pm25", "no2", "co", "o3", "nox", "nmhc"]
Unit = Literal["ug/m3", "mg/m3", "ppb", "ppm", "raw"]
Role = Literal["owner", "editor", "viewer"]
Resolution = Literal["raw", "1h", "1d"]
Language = Literal["en", "ur", "ar", "es"]
Persona = Literal["general", "sensitive_group", "outdoor_worker", "school"]
Confidence = Literal["high", "medium", "low"]


def _known_timezone(name: str) -> str:
    if name not in available_timezones():
        raise ValueError("Use an IANA time zone, for example Asia/Karachi")
    return name


Timezone = Annotated[str, AfterValidator(_known_timezone)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class Schema(BaseModel):
    model_config = ConfigDict(from_attributes=True, protected_namespaces=())


class Problem(Schema):
    """RFC 7807 error."""

    type: str = "about:blank"
    title: str
    status: int
    detail: str | None = None
    errors: list[dict[str, Any]] | None = None


class Health(Schema):
    status: Literal["ok", "degraded"]
    database: bool
    redis: bool
    version: str


# --- accounts -------------------------------------------------------------------------------


class RegisterIn(Schema):
    email: EmailStr
    name: Name
    password: str = Field(min_length=10, max_length=200)
    workspace_name: Name


class LoginIn(Schema):
    email: EmailStr
    password: str = Field(max_length=200)


class WorkspaceIn(Schema):
    name: Name | None = None
    public_status: bool | None = None


class ApiKeyIn(Schema):
    label: Name


class ApiKeyOut(Schema):
    id: UUID
    label: str
    created_at: datetime


class ApiKeyCreated(ApiKeyOut):
    key: str = Field(description="Shown once. Only a hash is stored.")


class WorkspaceOut(Schema):
    id: UUID
    name: str
    slug: str
    role: Role
    public_status: bool
    data_notice: str | None = None


class MeOut(Schema):
    id: UUID
    email: EmailStr
    name: str
    workspaces: list[WorkspaceOut]


# --- network --------------------------------------------------------------------------------


class SiteIn(Schema):
    name: Name
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    timezone: Timezone = "UTC"
    is_reference: bool = False
    license: str | None = None
    attribution: str | None = None


class SiteOut(SiteIn):
    id: UUID


class SensorIn(Schema):
    site_id: UUID
    name: Name
    pollutant: Pollutant
    unit: Unit
    vendor: str | None = None
    model: str | None = None
    is_reference: bool = False


class LatestReading(Schema):
    ts: datetime = Field(
        description="Time of the newest reading in this value. A calibrated value covers an hour"
    )
    value: float
    calibrated: bool
    lo: float | None = None
    hi: float | None = None


class SensorOut(SensorIn):
    id: UUID
    site_name: str
    status: Literal["active", "paused", "retired"]
    online: bool
    drifting: bool
    latest: LatestReading | None = None
    category: str | None = Field(
        None, description="Current category. Empty when the newest reading is over a day old"
    )
    category_value: float | None = Field(
        None, description="The average that the category is based on, in the sensor's unit"
    )
    category_hours: int | None = Field(None, description="How many hours that average covers")
    calibration_id: UUID | None = None
    feed: Literal["airgradient", "openaq"] | None = Field(
        None, description="Where new readings come from by themselves. Empty for uploads"
    )


class SeriesPoint(Schema):
    t: datetime
    value: float | None
    lo: float | None = None
    hi: float | None = None
    flag: int = Field(0, description="0 ok, 1 interpolated, 2 outlier, 3 missing")


class SeriesOut(Schema):
    sensor_id: UUID
    unit: Unit
    resolution: Resolution
    calibrated: bool
    downsampled: bool
    points: list[SeriesPoint] = Field(max_length=2000)


class TrendOut(Schema):
    sensor_id: UUID
    values: list[float | None] = Field(description="Six-hour means, oldest first")


# --- jobs and ingestion ---------------------------------------------------------------------


class JobRef(Schema):
    job_id: UUID


class JobOut(Schema):
    id: UUID
    kind: str
    status: Literal["queued", "running", "succeeded", "failed"]
    progress: float = Field(ge=0, le=1)
    stage: str | None = None
    message: str | None = None
    result: dict[str, Any] | None = None
    created_at: datetime
    finished_at: datetime | None = None


class OpenAQIn(Schema):
    location_ids: list[int] = Field(min_length=1, max_length=20)
    days: int = Field(90, ge=1, le=365)


class AirGradientIn(OpenAQIn):
    timezone: Timezone | None = Field(
        None, description="Time zone of new sites. Default: the one on the map, which can be wrong"
    )


class FoundSensor(Schema):
    location_id: int
    name: str
    lat: float
    lon: float
    distance_km: float
    is_reference: bool
    pm25: float = Field(description="Newest value in µg/m³, as the map gives it")
    measured_at: datetime
    source: str = Field(description="Network the reading comes from, such as AirGradient or OpenAQ")
    linked: bool = Field(description="Already in this workspace")


class NearbyOut(Schema):
    """Live sensors around a place, nearest first."""

    place: str
    lat: float
    lon: float
    timezone: str
    total: int
    sensors: list[FoundSensor]


# --- calibration and drift ------------------------------------------------------------------


class CalibrationIn(Schema):
    reference_sensor_id: UUID
    trained_from: datetime | None = None
    trained_to: datetime | None = None
    confidence: float = Field(0.9, gt=0.5, lt=1)


class ScatterPoint(Schema):
    reference: float
    before: float = Field(description="Linear fit on the sensor's own signal")
    after: float


class CalibrationCard(ModelCard):
    """The model card, plus what the calibration page shows."""

    scatter: list[ScatterPoint] = Field(description="Up to 400 test hours")
    signals: list[str]
    reference: str


class CalibrationOut(Schema):
    id: UUID
    sensor_id: UUID
    reference_sensor_id: UUID
    algorithm: str
    status: Literal["training", "active", "superseded", "failed"]
    model_card: CalibrationCard
    trained_from: datetime | None
    trained_to: datetime | None
    created_at: datetime


class DriftDetails(Schema):
    bias: float | None = Field(None, description="Average offset from the reference that week")
    reference_mean: float | None = None
    validation_rmse: float | None = None
    distance: dict[str, float] | None = Field(None, description="Input drift only, per signal")


class DriftEventOut(Schema):
    id: UUID
    sensor_id: UUID
    sensor_name: str
    site_name: str
    detected_at: datetime
    kind: Literal["error_drift", "input_drift"]
    score: float
    threshold: float
    details: DriftDetails
    acknowledged_at: datetime | None = None


class ErrorPoint(Schema):
    day: date
    rmse: float
    threshold: float = Field(
        description="An alert starts after three days above it. It rises in dirtier weeks for "
        "particle sensors, which then err more"
    )
    alert: bool


class ErrorSeriesOut(Schema):
    unit: str
    points: list[ErrorPoint]


# --- standards, categories and compliance ---------------------------------------------------


class CategoryOut(Schema):
    code: str
    label: str
    color: str


class StandardOut(Schema):
    code: str
    name: str
    kind: Literal["index", "guideline", "mapping"]
    version: str
    source_url: str
    source_note: str
    verified: bool
    categories: list[CategoryOut]
    pollutants: list[str]


class CategorizeIn(Schema):
    standard: str
    pollutant: Pollutant
    unit: Unit
    averaging: str
    values: list[float | None] = Field(min_length=1, max_length=10_000)
    half_width: float | None = Field(
        None, ge=0, description="Half the prediction interval, in the same unit as the values"
    )


class CategoryResult(Schema):
    category: str | None
    index: float | None
    possible: list[str] = Field(description="Every category the interval reaches")
    confidence: Confidence | None


class CategorizeOut(Schema):
    standard: str
    results: list[CategoryResult]


class ComplianceRow(Schema):
    site_id: UUID
    site_name: str
    pollutant: Pollutant
    averaging: str
    limit: float
    unit: str
    basis: Literal["reference", "calibrated", "uncalibrated"]
    days_with_data: int
    exceedance_days: int
    exceedance_days_low: int = Field(
        description="Fewest days it could be. The same as the count when the basis is "
        "'uncalibrated', because such a sensor has no error range"
    )
    exceedance_days_high: int
    allowed_per_year: int | None


class DayResult(Schema):
    day: date
    mean: float = Field(description="In the standard's unit and averaging period")
    category: str | None = Field(description="Empty for guidelines, which have no categories")
    exceeds: bool
    certain: bool = Field(description="True when the whole interval gives the same answer")


class DayCategory(DayResult):
    start: datetime = Field(description="When the day began at the site")


class ComplianceDay(DayResult):
    site_id: UUID
    pollutant: Pollutant


class ComplianceOut(Schema):
    standard: str
    rows: list[ComplianceRow]
    days: list[ComplianceDay]


# --- classifier lab -------------------------------------------------------------------------


class ClassifierTrainIn(Schema):
    target_sensor_id: UUID
    feature_sensor_ids: list[UUID] = Field(min_length=1, max_length=20)
    bands: Literal["standard", "tertile"] = "standard"
    val_start: date
    test_start: date


class TuningRow(Schema):
    k: int
    weights: str
    p: int
    scaled: bool
    macro_f1: float


class MonthlyScore(Schema):
    month: str
    n: int
    frozen: float
    retrained: float


class ClassifierResult(Schema):
    bands: Literal["standard", "tertile"]
    labels: list[str]
    knn_params: dict[str, int | str]
    lgbm_rounds: int
    reports: dict[str, ClassificationReport]
    tuning: list[TuningRow]
    monthly: list[MonthlyScore]
    hours: dict[str, int]
    data_hash: str


class ClassifierRunOut(Schema):
    id: UUID
    target_sensor_id: UUID
    result: ClassifierResult
    created_at: datetime


# --- agents, reports and the public page ----------------------------------------------------


class ChatIn(Schema):
    message: str = Field(min_length=1, max_length=2000)
    thread_id: UUID | None = None


class Table(Schema):
    kind: Literal["table"]
    head: list[str]
    rows: list[list[Any]]
    more: int = Field(description="Rows that were left out")


class LineChart(Schema):
    kind: Literal["line_chart"]
    title: str
    unit: str
    points: list[tuple[datetime, float | None, float | None, float | None]] = Field(
        description="Time, value, and the low and high end of its range"
    )


Display = Annotated[Table | LineChart, Field(discriminator="kind")]


class ToolStep(Schema):
    """One look at the data on the way to an answer."""

    id: str
    name: str
    arguments: dict[str, Any] = {}
    ok: bool
    summary: str
    ms: int
    display: Display | None = None


class MessageOut(Schema):
    id: UUID
    role: Literal["user", "assistant"]
    text: str
    steps: list[ToolStep] = []
    withheld: int = Field(0, description="Sentences left out because a number had no source")
    created_at: datetime


class ThreadOut(Schema):
    id: UUID
    title: str
    created_at: datetime


class ThreadDetail(ThreadOut):
    messages: list[MessageOut]


class ThreadEvent(Schema):
    type: Literal["thread"] = "thread"
    thread: ThreadOut


class ToolStartEvent(Schema):
    type: Literal["tool_start"] = "tool_start"
    id: str
    name: str
    arguments: dict[str, Any]


class ToolEndEvent(ToolStep):
    type: Literal["tool_end"] = "tool_end"


class TextEvent(Schema):
    type: Literal["text"] = "text"
    text: str


class WithheldEvent(Schema):
    type: Literal["withheld"] = "withheld"
    numbers: list[str]


class ErrorEvent(Schema):
    type: Literal["error"] = "error"
    message: str


class DoneEvent(Schema):
    type: Literal["done"] = "done"


class ChatEvent(
    RootModel[
        Annotated[
            ThreadEvent
            | ToolStartEvent
            | ToolEndEvent
            | TextEvent
            | WithheldEvent
            | ErrorEvent
            | DoneEvent,
            Field(discriminator="type"),
        ]
    ]
):
    """One server-sent event of an answer."""


# --- advice and reports ---------------------------------------------------------------------


class SourceLink(Schema):
    title: str
    url: str


class AdviceOut(Schema):
    lines: list[str] = Field(min_length=1, max_length=4)
    sources: list[SourceLink]
    unofficial_translation: bool


class ReportIn(Schema):
    period_start: date
    period_end: date = Field(description="Last day, included")
    language: Language = "en"


class ReportOut(Schema):
    id: UUID
    period_start: date
    period_end: date
    language: Language
    created_at: datetime


class PublicSite(Schema):
    name: str
    lat: float
    lon: float
    pollutant: Pollutant | None
    category: str | None
    updated_at: datetime | None
    attribution: str | None = Field(description="Who measured this. Show it with the data")
    license: str | None


class PublicStatusOut(Schema):
    workspace: str
    data_notice: str | None
    live: bool = Field(description="True when new readings come in by themselves")
    standard: str
    worst: str | None = Field(description="The site with the worst air now")
    sites: list[PublicSite]


class OverviewOut(Schema):
    sensors_total: int
    sensors_online: int
    sensors_drifting: int
    completeness_pct: float | None
    days_measured: int = Field(description="Days with enough readings, added up over the sites")
    exceedance_days: int = Field(description="How many of those days were over the limit")
    exceedance_days_low: int
    exceedance_days_high: int
    exceedance_days_uncalibrated: int = Field(
        description="How many of the days come from sensors without an error range"
    )

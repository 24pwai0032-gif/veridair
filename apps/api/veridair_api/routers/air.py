from __future__ import annotations

from datetime import datetime
from typing import Annotated

import numpy as np
from fastapi import APIRouter, HTTPException, Query

from veridair_ml.standards import Standard, categorize, convert, list_standards, load_standard
from veridair_ml.uncertainty import confidence_label, possible_categories

from ..deps import Ctx, Db
from ..schemas import (
    CategorizeIn,
    CategorizeOut,
    CategoryOut,
    CategoryResult,
    ComplianceOut,
    PublicStatusOut,
    StandardOut,
)
from ..services import network, reporting
from .network import From, To, period

router = APIRouter(tags=["Standards"])


def _describe(standard: Standard) -> StandardOut:
    return StandardOut(
        code=standard.code,
        name=standard.name,
        kind=standard.kind,
        version=standard.version,
        source_url=str(standard.source_url),
        source_note=standard.source_note,
        verified=standard.verified,
        categories=[CategoryOut(**c.model_dump()) for c in standard.categories],
        pollutants=sorted({*standard.pollutants, *standard.guidelines}),
    )


@router.get("/standards")
async def get_standards() -> list[StandardOut]:
    """List the available standards and their sources"""
    return [_describe(load_standard(code)) for code in list_standards()]


@router.post("/categorize")
async def categorize_values(body: CategorizeIn, ctx: Ctx) -> CategorizeOut:
    """Put concentrations into a standard's categories, with a confidence level"""
    standard = network.get_standard(body.standard)
    bands = standard.pollutants.get(body.pollutant)
    if bands is None:
        raise HTTPException(422, f"{standard.name} has no categories for {body.pollutant}")
    if body.averaging != bands.averaging:
        raise HTTPException(
            422, f"{standard.name} bands {body.pollutant} as a {bands.averaging} average"
        )
    raw = np.array([np.nan if v is None else v for v in body.values], dtype=float)
    try:
        values = convert(raw, body.pollutant, body.unit, bands.unit)
        width = convert([body.half_width or 0.0], body.pollutant, body.unit, bands.unit)[0]
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    table = categorize(values, standard, body.pollutant)
    ranges = possible_categories(values - width, values + width, standard, body.pollutant)
    results = []
    for category, index, possible in zip(table["category"], table["index"], ranges, strict=True):
        known = isinstance(category, str)
        results.append(
            CategoryResult(
                category=category if known else None,
                index=float(index) if known else None,
                possible=possible if known else [],
                confidence=confidence_label(len(possible))
                if known and body.half_width is not None
                else None,
            )
        )
    return CategorizeOut(standard=standard.code, results=results)


@router.get("/compliance")
async def get_compliance(
    ctx: Ctx,
    db: Db,
    standard: Annotated[str, Query()] = "who_aqg_2021",
    start: From = None,
    end: To = None,
) -> ComplianceOut:
    """Count exceedance days per site, with a confidence range"""
    first, last = period(start, end, days=365)
    return await _compliance(db, ctx, network.get_standard(standard), first, last)


async def _compliance(
    db: Db, ctx: Ctx, standard: Standard, start: datetime, end: datetime
) -> ComplianceOut:
    if standard.kind == "mapping":
        raise HTTPException(422, f"{standard.name} has no limits to compare with")
    return await reporting.compliance(db, ctx.workspace_id, standard, start, end)


@router.get("/public/{slug}/status", tags=["Public"])
async def get_public_status(slug: str, db: Db, standard: str = "us_epa_2024") -> PublicStatusOut:
    """Public status page data. No sign-in needed"""
    chosen = network.get_standard(standard)
    if chosen.kind != "index":
        raise HTTPException(422, "The status page needs a standard with categories")
    return await reporting.public_status(db, slug, chosen)

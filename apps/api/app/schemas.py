"""Pydantic v2 response & request schemas for Geolysis API."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class ConfigUpdateRequest(BaseModel):
    w1: float | None = Field(default=None, ge=0.0, le=1.0)
    w2: float | None = Field(default=None, ge=0.0, le=1.0)
    w3: float | None = Field(default=None, ge=0.0, le=1.0)
    green: float | None = Field(default=None, ge=0.5, le=1.0)
    red: float | None = Field(default=None, ge=0.1, le=0.8)
    deviation_minor_m: float | None = Field(default=None, ge=0.5, le=5.0)
    area_minor_pct: float | None = Field(default=None, ge=1.0, le=15.0)
    reset: bool = False


class ConflictOut(BaseModel):
    kind: str
    conflict_type: str
    label: str
    severity: Literal["major", "minor"]
    penalty: float
    detail: str
    other_parcel_id: str | None = None


class ParcelSummaryOut(BaseModel):
    parcel_id: str
    ulpin_ready_id: str
    block: str
    owner: str
    area_m2: float
    perimeter_m: float
    confidence_score: float
    status: Literal["Green", "Yellow", "Red"]
    status_code: Literal["G", "Y", "R"]
    primary_issue: str | None
    sources: list[str]
    hausdorff_m: float | None = None


class ParcelDetailOut(ParcelSummaryOut):
    recommended_action: str
    metrics: dict[str, Any]
    parts: dict[str, Any]
    conflicts: list[ConflictOut]
    municipal_owner: str | None = None
    municipal_claimed_id: str | None = None
    municipal_address: str | None = None
    geometries: dict[str, Any]
    overlaps: list[dict[str, Any]]


class StatsOut(BaseModel):
    total_parcels: int
    green_count: int
    yellow_count: int
    red_count: int
    mean_confidence: float
    issue_counts: dict[str, int]
    total_conflicts: int
    overlap_count: int
    cadastral_count: int
    drone_count: int
    gnss_count: int
    municipal_count: int
    drone_matched_count: int
    municipal_by_id_count: int
    municipal_by_geo_count: int
    valid_geometries_count: int
    engine_ms: float
    run_number: int
    batch_applied: int
    ortho_variant: str

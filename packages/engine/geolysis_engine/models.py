"""Typed domain models for the Geolysis pure-Python GeoAI engine."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from shapely.geometry import Point, Polygon

StatusType = Literal["G", "Y", "R"]
StatusLabel = Literal["Green", "Yellow", "Red"]
ConflictFamily = Literal["overlap", "boundary_deviation", "attribute_mismatch", "source_gap"]
SeverityType = Literal["major", "minor"]

STATUS_LABELS: dict[StatusType, StatusLabel] = {
    "G": "Green",
    "Y": "Yellow",
    "R": "Red",
}


@dataclass
class CadastralRecord:
    parcel_id: str
    block: str
    owner: str
    geometry_metric: Polygon
    geometry_wgs84: Polygon
    ulpin_ready_id: str
    raw_attributes: dict[str, Any] = field(default_factory=dict)


@dataclass
class DroneFeature:
    feature_idx: int
    geometry_metric: Polygon
    geometry_wgs84: Polygon
    raw_attributes: dict[str, Any] = field(default_factory=dict)


@dataclass
class GnssPoint:
    point_id: str
    parcel_hint: str | None
    point_metric: Point
    point_wgs84: Point
    elevation_m: float = 431.0


@dataclass
class MunicipalRecord:
    claimed_id: str
    owner: str
    area_m2: float
    address: str
    point_metric: Point
    point_wgs84: Point
    raw_attributes: dict[str, Any] = field(default_factory=dict)


@dataclass
class ConflictItem:
    kind: str  # overlap, dev, area, owner, id, missing, nodrone
    conflict_type: ConflictFamily
    label: str
    severity: SeverityType
    penalty: float
    detail: str
    other_parcel_id: str | None = None


@dataclass
class OverlapPair:
    parcel_a: str
    parcel_b: str
    area_m2: float
    geometry_metric: Polygon
    geometry_wgs84: Polygon


@dataclass
class DeviationVector:
    parcel_id: str
    start_wgs84: tuple[float, float]
    end_wgs84: tuple[float, float]
    distance_m: float
    severity: SeverityType


@dataclass
class ParcelMetrics:
    area_cadastral_m2: float
    perim_cadastral_m: float
    area_drone_m2: float | None
    perim_drone_m: float | None
    area_harmonized_m2: float
    perim_harmonized_m: float
    area_municipal_m2: float | None
    iou: float | None
    hausdorff_m: float | None
    centroid_offset_m: float | None
    gnss_fit_m: float | None
    gnss_drone_fit_m: float | None
    area_diff_pct: float | None
    owner_similarity: float | None
    id_mismatch: str | None = None


@dataclass
class ScoreParts:
    geometric: float
    attribute: float
    source: float
    w1: float
    w2: float
    w3: float
    penalty: float
    source_count: int


@dataclass
class ReconciledParcel:
    parcel_id: str
    ulpin_ready_id: str
    block: str
    owner: str
    cadastral: CadastralRecord
    drone: DroneFeature | None
    gnss_points: list[GnssPoint]
    municipal: MunicipalRecord | None
    harmonized_metric: Polygon
    harmonized_wgs84: Polygon
    overlaps: list[OverlapPair]
    deviation_vectors: list[DeviationVector]
    metrics: ParcelMetrics
    parts: ScoreParts
    confidence_score: float
    status: StatusType
    conflicts: list[ConflictItem]
    primary_issue: str | None
    recommended_action: str
    sources: list[str]


@dataclass
class ReconciliationSummary:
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


@dataclass
class ReconciliationResult:
    parcels: list[ReconciledParcel]
    overlap_pairs: list[OverlapPair]
    deviation_vectors: list[DeviationVector]
    summary: ReconciliationSummary
    stage_timings_ms: dict[str, float]

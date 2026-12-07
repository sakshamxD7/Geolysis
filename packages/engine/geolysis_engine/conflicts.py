"""Conflict detection, primary issue ranking, and fusion-based recommended actions (FR-13..FR-16)."""

from __future__ import annotations

import math

from shapely.geometry import MultiPolygon, Polygon
from shapely.strtree import STRtree

from .config import EngineConfig
from .geoprocessing import clean_polygon, reproject_geom
from .models import (
    CadastralRecord,
    ConflictItem,
    DeviationVector,
    DroneFeature,
    MunicipalRecord,
    OverlapPair,
    ParcelMetrics,
)


def detect_cadastral_overlaps(
    cadastral: list[CadastralRecord],
    cfg: EngineConfig,
) -> tuple[list[OverlapPair], dict[str, list[OverlapPair]]]:
    """
    Detect pairwise intersections between distinct cadastral polygons (FR-13).
    Uses STRtree bbox pruning and reports all intersections > 0.05 m2, flagging
    pairs exceeding `cfg.thresholds.overlap_tol_m2`.
    """
    geoms = [c.geometry_metric for c in cadastral]
    tree = STRtree(geoms) if geoms else None
    per_parcel: dict[str, list[OverlapPair]] = {c.parcel_id: [] for c in cadastral}
    flagged_pairs: list[OverlapPair] = []

    if tree is None:
        return flagged_pairs, per_parcel

    seen: set[tuple[int, int]] = set()
    for i, cad_a in enumerate(cadastral):
        for j_raw in tree.query(cad_a.geometry_metric):
            j = int(j_raw)
            if j <= i or (i, j) in seen:
                continue
            seen.add((i, j))
            cad_b = cadastral[j]
            if not cad_a.geometry_metric.intersects(cad_b.geometry_metric):
                continue
            inter = cad_a.geometry_metric.intersection(cad_b.geometry_metric)
            if inter.is_empty or inter.area <= 0.05:
                continue
            inter_poly = clean_polygon(inter, min_area_m2=0.05)
            if inter_poly is None:
                continue
            wgs_poly = clean_polygon(
                reproject_geom(inter_poly, cfg.region.crs_metric, cfg.region.crs_storage),
                min_area_m2=1e-12,
            )
            if wgs_poly is None:
                continue

            pair = OverlapPair(
                parcel_a=cad_a.parcel_id,
                parcel_b=cad_b.parcel_id,
                area_m2=float(inter.area),
                geometry_metric=inter_poly,
                geometry_wgs84=wgs_poly,
            )
            per_parcel[cad_a.parcel_id].append(pair)
            per_parcel[cad_b.parcel_id].append(pair)
            if pair.area_m2 > cfg.thresholds.overlap_tol_m2:
                flagged_pairs.append(pair)

    return flagged_pairs, per_parcel


def compute_deviation_vectors(
    cad: CadastralRecord,
    drone: DroneFeature | None,
    metrics: ParcelMetrics,
    cfg: EngineConfig,
) -> list[DeviationVector]:
    """Compute vertex-to-vertex deviation vectors for parcels exceeding deviation tolerance."""
    if drone is None or metrics.hausdorff_m is None or metrics.hausdorff_m <= cfg.thresholds.deviation_minor_m:
        return []

    sev = "major" if metrics.hausdorff_m > cfg.thresholds.deviation_major_m else "minor"
    cad_verts = list(cad.geometry_metric.exterior.coords)[:-1]
    dro_verts = list(drone.geometry_metric.exterior.coords)[:-1]
    cad_wgs = list(cad.geometry_wgs84.exterior.coords)[:-1]
    dro_wgs = list(drone.geometry_wgs84.exterior.coords)[:-1]

    vectors: list[DeviationVector] = []
    min_vec = cfg.thresholds.deviation_minor_m * 0.8
    for i, (cx, cy) in enumerate(cad_verts):
        best_j = 0
        best_d = float("inf")
        for j, (dx, dy) in enumerate(dro_verts):
            d = math.hypot(dx - cx, dy - cy)
            if d < best_d:
                best_d = d
                best_j = j
        if best_d > min_vec:
            vectors.append(
                DeviationVector(
                    parcel_id=cad.parcel_id,
                    start_wgs84=(float(cad_wgs[i][0]), float(cad_wgs[i][1])),
                    end_wgs84=(float(dro_wgs[best_j][0]), float(dro_wgs[best_j][1])),
                    distance_m=float(best_d),
                    severity=sev,
                )
            )
    return vectors


def recommended_action_for(
    conflicts: list[ConflictItem],
    metrics: ParcelMetrics,
    muni: MunicipalRecord | None,
    cfg: EngineConfig,
) -> str:
    """
    Rule-based fusion recommendation (Section 5.4).
    Strictly non-adjudicatory: never declares ownership or settles legal disputes.
    """
    if not conflicts:
        return "No action needed. Boundaries and attributes agree across all sources."

    primary = conflicts[0]
    if primary.kind == "overlap":
        other = primary.other_parcel_id or "the neighbouring parcel"
        return (
            f"Prioritise a field re-survey of the shared boundary with {other}. "
            "Both records stay flagged until a surveyed line is recorded."
        )
    if primary.kind == "dev":
        gc, gd = metrics.gnss_fit_m, metrics.gnss_drone_fit_m
        if gc is not None and gd is not None:
            if gd < cfg.thresholds.deviation_minor_m + 0.6 and gc > cfg.thresholds.deviation_minor_m:
                return (
                    "Drone and GNSS agree against the cadastral sheet, so the record is likely stale. "
                    "Propose a cadastral update."
                )
            if gc < gd:
                return (
                    "GNSS supports the cadastral boundary. "
                    "Check orthomosaic georeferencing before changing the record."
                )
        return "Two geometry sources disagree. Schedule a GNSS check of corner points."
    if primary.kind == "area":
        return "Municipal area differs from the surveyed area. Verify on site, then update the property record."
    if primary.kind == "owner":
        return "Owner name differs between the cadastral and municipal records. Check against the mutation register."
    if primary.kind == "id":
        cited = muni.claimed_id if muni else "a sub-division number"
        return (
            f"The municipal record cites {cited}, which does not match this parcel. "
            "Reconcile the sub-division entry."
        )
    if primary.kind == "missing":
        return "No municipal property record was found for this parcel. Confirm assessment status with the local body."
    if primary.kind == "nodrone":
        return "Schedule a drone flight for this area. Geometry is currently single-source."
    return "Review flagged discrepancies and schedule field verification."


def evaluate_parcel_conflicts(
    cad: CadastralRecord,
    drone: DroneFeature | None,
    muni: MunicipalRecord | None,
    overlaps: list[OverlapPair],
    metrics: ParcelMetrics,
    cfg: EngineConfig,
) -> list[ConflictItem]:
    """Evaluate all conflict rules (Section 5.3) and return sorted by severity & penalty."""
    th = cfg.thresholds
    pen = cfg.penalties
    conflicts: list[ConflictItem] = []

    for ov in overlaps:
        if ov.area_m2 > th.overlap_tol_m2:
            other = ov.parcel_b if ov.parcel_a == cad.parcel_id else ov.parcel_a
            conflicts.append(
                ConflictItem(
                    kind="overlap",
                    conflict_type="overlap",
                    label="Overlap",
                    severity="major",
                    penalty=pen.overlap,
                    other_parcel_id=other,
                    detail=f"Overlaps {other} by {round(ov.area_m2)} m²",
                )
            )

    if metrics.hausdorff_m is not None:
        if metrics.hausdorff_m > th.deviation_major_m:
            conflicts.append(
                ConflictItem(
                    kind="dev",
                    conflict_type="boundary_deviation",
                    label="Boundary deviation",
                    severity="major",
                    penalty=pen.dev_major,
                    detail=f"Cadastral and drone boundaries differ by {metrics.hausdorff_m:.1f} m",
                )
            )
        elif metrics.hausdorff_m > th.deviation_minor_m:
            conflicts.append(
                ConflictItem(
                    kind="dev",
                    conflict_type="boundary_deviation",
                    label="Boundary deviation",
                    severity="minor",
                    penalty=pen.dev_minor,
                    detail=f"Cadastral and drone boundaries differ by {metrics.hausdorff_m:.1f} m",
                )
            )

    if metrics.area_diff_pct is not None and metrics.area_municipal_m2 is not None:
        am_fmt = f"{round(metrics.area_municipal_m2):,}"
        ah_fmt = f"{round(metrics.area_harmonized_m2):,}"
        detail = f"Municipal area {am_fmt} m² vs surveyed {ah_fmt} m² ({metrics.area_diff_pct:.1f}%)"
        if metrics.area_diff_pct > th.area_major_pct:
            conflicts.append(
                ConflictItem(
                    kind="area",
                    conflict_type="attribute_mismatch",
                    label="Area mismatch",
                    severity="major",
                    penalty=pen.area_major,
                    detail=detail,
                )
            )
        elif metrics.area_diff_pct > th.area_minor_pct:
            conflicts.append(
                ConflictItem(
                    kind="area",
                    conflict_type="attribute_mismatch",
                    label="Area mismatch",
                    severity="minor",
                    penalty=pen.area_minor,
                    detail=detail,
                )
            )

    if muni is not None and metrics.owner_similarity is not None and metrics.owner_similarity < th.owner_sim_min:
        conflicts.append(
            ConflictItem(
                kind="owner",
                conflict_type="attribute_mismatch",
                label="Owner mismatch",
                severity="minor",
                penalty=pen.owner_mismatch,
                detail=f'Cadastral "{cad.owner}" vs municipal "{muni.owner}"',
            )
        )

    if metrics.id_mismatch:
        conflicts.append(
            ConflictItem(
                kind="id",
                conflict_type="attribute_mismatch",
                label="Survey no. mismatch",
                severity="minor",
                penalty=pen.id_mismatch,
                detail=f"Municipal record cites {metrics.id_mismatch}, joined by location",
            )
        )

    if muni is None:
        conflicts.append(
            ConflictItem(
                kind="missing",
                conflict_type="attribute_mismatch",
                label="Missing municipal record",
                severity="minor",
                penalty=pen.missing_municipal,
                detail="No municipal record joined to this parcel",
            )
        )

    if drone is None:
        conflicts.append(
            ConflictItem(
                kind="nodrone",
                conflict_type="source_gap",
                label="No drone coverage",
                severity="minor",
                penalty=pen.no_drone,
                detail="Outside drone flight area; geometry is single-source",
            )
        )

    conflicts.sort(key=lambda c: (0 if c.severity == "major" else 1, -c.penalty, c.kind))
    return conflicts

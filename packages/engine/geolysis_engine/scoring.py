"""Confidence scoring and status classification (FR-17..FR-19, PRD §11, Master §5.2-5.4)."""

from __future__ import annotations

from .config import EngineConfig
from .conflicts import evaluate_parcel_conflicts, recommended_action_for
from .models import (
    CadastralRecord,
    DroneFeature,
    GnssPoint,
    MunicipalRecord,
    OverlapPair,
    ParcelMetrics,
    ReconciledParcel,
    ScoreParts,
    StatusType,
)


def _clamp(val: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, val))


def score_parcel(
    cad: CadastralRecord,
    drone: DroneFeature | None,
    gnss: list[GnssPoint],
    muni: MunicipalRecord | None,
    overlaps: list[OverlapPair],
    metrics: ParcelMetrics,
    cfg: EngineConfig,
) -> tuple[float, StatusType, ScoreParts, list, str | None, str]:
    """
    Compute confidence score, status (G/Y/R), sub-score breakdown, conflicts,
    primary issue, and recommended action for one parcel.
    """
    w1, w2, w3 = cfg.weights.normalized()

    # Geometric score g
    gs = _clamp(1.0 - (metrics.gnss_fit_m - 0.5) / 4.5) if metrics.gnss_fit_m is not None else None
    if metrics.iou is not None:
        g = _clamp((metrics.iou - 0.45) / 0.40)
        if gs is not None:
            g = 0.65 * g + 0.35 * gs
    else:
        g = (0.45 + 0.35 * gs) if gs is not None else 0.45

    # Attribute score a
    if muni is not None and metrics.area_diff_pct is not None and metrics.owner_similarity is not None:
        area_score = _clamp(1.0 - (metrics.area_diff_pct - 2.0) / 23.0)
        owner_score = 1.0 if metrics.owner_similarity >= cfg.thresholds.owner_sim_min else 0.3
        id_score = 0.4 if metrics.id_mismatch else 1.0
        a = 0.55 * area_score + 0.25 * owner_score + 0.20 * id_score
    else:
        a = 0.5

    # Source reliability s
    source_count = 1 + (1 if drone is not None else 0) + (1 if gnss else 0) + (1 if muni is not None else 0)
    s = source_count / 4.0

    conflicts = evaluate_parcel_conflicts(cad, drone, muni, overlaps, metrics, cfg)
    total_penalty = sum(c.penalty for c in conflicts)
    raw_score = w1 * g + w2 * a + w3 * s - total_penalty
    final_score = _clamp(raw_score, 0.0, 1.0)

    has_major = any(c.severity == "major" for c in conflicts)
    if has_major or final_score < cfg.thresholds.red:
        status: StatusType = "R"
    elif final_score >= cfg.thresholds.green and not conflicts:
        status = "G"
    else:
        status = "Y"

    primary_issue = conflicts[0].label if conflicts else None
    action = recommended_action_for(conflicts, metrics, muni, cfg)
    parts = ScoreParts(
        geometric=g,
        attribute=a,
        source=s,
        w1=w1,
        w2=w2,
        w3=w3,
        penalty=total_penalty,
        source_count=source_count,
    )
    return final_score, status, parts, conflicts, primary_issue, action


def rescore_parcels(parcels: list[ReconciledParcel], cfg: EngineConfig) -> list[ReconciledParcel]:
    """
    Fast live re-scoring of already-matched parcels using an updated EngineConfig
    (<10 ms for 240 parcels). Does not mutate geometry or mutate DB state.
    """
    updated: list[ReconciledParcel] = []
    for p in parcels:
        final_score, status, parts, conflicts, primary_issue, action = score_parcel(
            cad=p.cadastral,
            drone=p.drone,
            gnss=p.gnss_points,
            muni=p.municipal,
            overlaps=p.overlaps,
            metrics=p.metrics,
            cfg=cfg,
        )
        updated.append(
            ReconciledParcel(
                parcel_id=p.parcel_id,
                ulpin_ready_id=p.ulpin_ready_id,
                block=p.block,
                owner=p.owner,
                cadastral=p.cadastral,
                drone=p.drone,
                gnss_points=p.gnss_points,
                municipal=p.municipal,
                harmonized_metric=p.harmonized_metric,
                harmonized_wgs84=p.harmonized_wgs84,
                overlaps=p.overlaps,
                deviation_vectors=p.deviation_vectors,
                metrics=p.metrics,
                parts=parts,
                confidence_score=final_score,
                status=status,
                conflicts=conflicts,
                primary_issue=primary_issue,
                recommended_action=action,
                sources=p.sources,
            )
        )
    return updated

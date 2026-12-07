"""End-to-end 7-stage GeoAI reconciliation pipeline with stage telemetry (NFR-1, NFR-3)."""

from __future__ import annotations

import time
from typing import Callable

from .config import EngineConfig
from .conflicts import compute_deviation_vectors, detect_cadastral_overlaps
from .matching import compute_parcel_metrics, match_sources
from .models import (
    CadastralRecord,
    DeviationVector,
    DroneFeature,
    GnssPoint,
    MunicipalRecord,
    ReconciledParcel,
    ReconciliationResult,
    ReconciliationSummary,
)
from .scoring import score_parcel


def reconcile(
    cadastral: list[CadastralRecord],
    drone_features: list[DroneFeature],
    gnss_points: list[GnssPoint],
    municipal_records: list[MunicipalRecord],
    cfg: EngineConfig | None = None,
    stage_callback: Callable[[int, str, float, dict], None] | None = None,
) -> ReconciliationResult:
    """
    Deterministic, idempotent multi-source reconciliation pipeline (FR-6..FR-19, NFR-3).
    Measures real wall-clock timings for each stage and the full pass.
    """
    cfg = cfg or EngineConfig.from_yaml()
    timings: dict[str, float] = {}
    t_total_start = time.perf_counter()

    # Stage 1: Ingestion summary (records already parsed & validated)
    t0 = time.perf_counter()
    nc = len(cadastral)
    nd = len(drone_features)
    ng = len(gnss_points)
    nm = len(municipal_records)
    timings["ingestion"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            0,
            "Ingestion",
            timings["ingestion"],
            {"cadastral": nc, "drone": nd, "gnss": ng, "municipal": nm},
        )

    # Stage 2: Geo-processing validation check
    t0 = time.perf_counter()
    valid_count = sum(1 for c in cadastral if c.geometry_metric.is_valid and c.geometry_metric.area > 1.0)
    timings["geoprocessing"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            1,
            "Geo-processing",
            timings["geoprocessing"],
            {"valid_geometries": valid_count, "total_cadastral": nc},
        )

    # Stage 3: Spatial staging accounting
    t0 = time.perf_counter()
    timings["spatial_db"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            2,
            "Spatial database",
            timings["spatial_db"],
            {"staged_rows": nc + nd + ng + nm},
        )

    # Stage 4: GeoAI matching & metric computation
    t0 = time.perf_counter()
    drone_map, gnss_map, muni_map, match_stats = match_sources(
        cadastral, drone_features, gnss_points, municipal_records, cfg
    )
    metrics_map = {}
    for cad in cadastral:
        muni_rec, id_mis = muni_map[cad.parcel_id]
        metrics_map[cad.parcel_id] = compute_parcel_metrics(
            cad=cad,
            drone=drone_map[cad.parcel_id],
            gnss=gnss_map[cad.parcel_id],
            muni=muni_rec,
            id_mismatch=id_mis,
            cfg=cfg,
        )
    timings["geoai_matching"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            3,
            "GeoAI engine",
            timings["geoai_matching"],
            {
                "drone_matched": match_stats["drone_matched"],
                "drone_total": nd,
                "municipal_by_id": match_stats["municipal_by_id"],
                "municipal_by_geo": match_stats["municipal_by_geo"],
            },
        )

    # Stage 5: Conflict detection (pairwise overlaps + deviation vectors)
    t0 = time.perf_counter()
    overlap_pairs, per_parcel_overlaps = detect_cadastral_overlaps(cadastral, cfg)
    all_dev_vectors: list[DeviationVector] = []
    parcel_dev_vectors: dict[str, list[DeviationVector]] = {}
    for cad in cadastral:
        vecs = compute_deviation_vectors(cad, drone_map[cad.parcel_id], metrics_map[cad.parcel_id], cfg)
        parcel_dev_vectors[cad.parcel_id] = vecs
        all_dev_vectors.extend(vecs)
    timings["conflict_detection"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            4,
            "Conflict engine",
            timings["conflict_detection"],
            {"overlap_pairs": len(overlap_pairs), "deviation_vectors": len(all_dev_vectors)},
        )

    # Stage 6: Confidence scoring
    t0 = time.perf_counter()
    reconciled: list[ReconciledParcel] = []
    issue_counts: dict[str, int] = {}
    green_n = yellow_n = red_n = total_conflicts = 0
    score_sum = 0.0

    for cad in cadastral:
        pid = cad.parcel_id
        dro = drone_map[pid]
        gns = gnss_map[pid]
        mun, _ = muni_map[pid]
        ovs = per_parcel_overlaps[pid]
        met = metrics_map[pid]

        final_score, status, parts, conflicts, primary_issue, action = score_parcel(
            cad=cad, drone=dro, gnss=gns, muni=mun, overlaps=ovs, metrics=met, cfg=cfg
        )

        sources = ["Cadastral"]
        if dro is not None:
            sources.append("Drone")
        if gns:
            sources.append("GNSS")
        if mun is not None:
            sources.append("Municipal")

        harmonized_metric = dro.geometry_metric if dro is not None else cad.geometry_metric
        harmonized_wgs84 = dro.geometry_wgs84 if dro is not None else cad.geometry_wgs84

        reconciled.append(
            ReconciledParcel(
                parcel_id=pid,
                ulpin_ready_id=cad.ulpin_ready_id,
                block=cad.block,
                owner=cad.owner,
                cadastral=cad,
                drone=dro,
                gnss_points=gns,
                municipal=mun,
                harmonized_metric=harmonized_metric,
                harmonized_wgs84=harmonized_wgs84,
                overlaps=ovs,
                deviation_vectors=parcel_dev_vectors[pid],
                metrics=met,
                parts=parts,
                confidence_score=final_score,
                status=status,
                conflicts=conflicts,
                primary_issue=primary_issue,
                recommended_action=action,
                sources=sources,
            )
        )

        if status == "G":
            green_n += 1
        elif status == "Y":
            yellow_n += 1
        else:
            red_n += 1
        score_sum += final_score
        for c in conflicts:
            issue_counts[c.label] = issue_counts.get(c.label, 0) + 1
            total_conflicts += 1

    timings["confidence_scoring"] = (time.perf_counter() - t0) * 1000.0
    if stage_callback:
        stage_callback(
            5,
            "Confidence engine",
            timings["confidence_scoring"],
            {
                "green": green_n,
                "yellow": yellow_n,
                "red": red_n,
                "mean_confidence": round(score_sum / max(1, nc), 4),
            },
        )

    engine_ms = (time.perf_counter() - t_total_start) * 1000.0
    timings["webgis"] = 0.0
    if stage_callback:
        stage_callback(6, "WebGIS", timings["webgis"], {"engine_ms": round(engine_ms, 2)})

    summary = ReconciliationSummary(
        total_parcels=nc,
        green_count=green_n,
        yellow_count=yellow_n,
        red_count=red_n,
        mean_confidence=score_sum / max(1, nc),
        issue_counts=issue_counts,
        total_conflicts=total_conflicts,
        overlap_count=len(overlap_pairs),
        cadastral_count=nc,
        drone_count=nd,
        gnss_count=ng,
        municipal_count=nm,
        drone_matched_count=match_stats["drone_matched"],
        municipal_by_id_count=match_stats["municipal_by_id"],
        municipal_by_geo_count=match_stats["municipal_by_geo"],
        valid_geometries_count=valid_count,
        engine_ms=engine_ms,
    )
    return ReconciliationResult(
        parcels=reconciled,
        overlap_pairs=overlap_pairs,
        deviation_vectors=all_dev_vectors,
        summary=summary,
        stage_timings_ms=timings,
    )

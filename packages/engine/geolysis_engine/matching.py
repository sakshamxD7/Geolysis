"""GeoAI spatial matching and boundary/attribute metrics (FR-9..FR-12)."""

from __future__ import annotations

import math
from typing import Iterable

from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree

from .config import EngineConfig
from .geoprocessing import densify_ring
from .models import (
    CadastralRecord,
    DroneFeature,
    GnssPoint,
    MunicipalRecord,
    ParcelMetrics,
)


def compute_iou(poly_a: Polygon, poly_b: Polygon) -> float:
    if not poly_a.intersects(poly_b):
        return 0.0
    inter_area = poly_a.intersection(poly_b).area
    if inter_area <= 0:
        return 0.0
    union_area = poly_a.area + poly_b.area - inter_area
    return float(inter_area / union_area) if union_area > 0 else 0.0


def densified_hausdorff_m(poly_a: Polygon, poly_b: Polygon, step_m: float = 3.0) -> float:
    """
    Bidirectional Hausdorff distance between polygon boundaries after densifying edges
    every `step_m` meters (Section 5.1). Matches JS `hausdorff()` semantics closely.
    """
    ext_a = poly_a.exterior
    ext_b = poly_b.exterior
    pts_a = densify_ring(ext_a.coords, step_m)
    pts_b = densify_ring(ext_b.coords, step_m)
    max_d = 0.0
    for x, y in pts_a:
        d = ext_b.distance(Point(x, y))
        if d > max_d:
            max_d = d
    for x, y in pts_b:
        d = ext_a.distance(Point(x, y))
        if d > max_d:
            max_d = d
    return float(max_d)


def mean_min_vertex_distance_m(points: Iterable[GnssPoint], poly: Polygon) -> float | None:
    pts = list(points)
    if not pts:
        return None
    vertices = list(poly.exterior.coords)[:-1]
    if not vertices:
        return None
    total = 0.0
    for gp in pts:
        px, py = gp.point_metric.x, gp.point_metric.y
        best = min(math.hypot(px - vx, py - vy) for vx, vy in vertices)
        total += best
    return total / len(pts)


def owner_token_jaccard(owner_a: str, owner_b: str) -> float:
    ta = {t for t in owner_a.lower().split() if t}
    tb = {t for t in owner_b.lower().split() if t}
    if not ta and not tb:
        return 1.0
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def match_sources(
    cadastral: list[CadastralRecord],
    drone_features: list[DroneFeature],
    gnss_points: list[GnssPoint],
    municipal_records: list[MunicipalRecord],
    cfg: EngineConfig,
) -> tuple[
    dict[str, DroneFeature | None],
    dict[str, list[GnssPoint]],
    dict[str, tuple[MunicipalRecord | None, str | None]],
    dict[str, int],
]:
    """
    Match drone polygons (max IoU > 0.3), GNSS points (hint or nearest parcel),
    and municipal records (ID-first with point-in-polygon fallback).
    """
    cad_geoms = [c.geometry_metric for c in cadastral]
    cad_tree = STRtree(cad_geoms) if cad_geoms else None
    cad_by_id = {c.parcel_id: c for c in cadastral}

    # 1. Drone matching by max IoU
    best_drone: dict[str, tuple[DroneFeature, float]] = {}
    iou_min = cfg.thresholds.iou_match_min
    if cad_tree is not None:
        for df in drone_features:
            cand_indices = cad_tree.query(df.geometry_metric)
            best_pid: str | None = None
            best_iou = 0.0
            for idx in cand_indices:
                cad = cadastral[int(idx)]
                val = compute_iou(df.geometry_metric, cad.geometry_metric)
                if val > best_iou:
                    best_iou = val
                    best_pid = cad.parcel_id
            if best_pid is not None and best_iou > iou_min:
                prev = best_drone.get(best_pid)
                if prev is None or best_iou > prev[1]:
                    best_drone[best_pid] = (df, best_iou)

    drone_map: dict[str, DroneFeature | None] = {
        c.parcel_id: best_drone[c.parcel_id][0] if c.parcel_id in best_drone else None
        for c in cadastral
    }

    # 2. GNSS association (parcel_hint first if valid, else point-in-polygon / within 3m buffer)
    gnss_map: dict[str, list[GnssPoint]] = {c.parcel_id: [] for c in cadastral}
    if cad_tree is not None:
        for gp in gnss_points:
            if gp.parcel_hint and gp.parcel_hint in gnss_map:
                gnss_map[gp.parcel_hint].append(gp)
                continue
            cand_indices = cad_tree.query(gp.point_metric.buffer(3.0))
            best_pid = None
            best_dist = float("inf")
            for idx in cand_indices:
                cad = cadastral[int(idx)]
                if cad.geometry_metric.covers(gp.point_metric):
                    best_pid = cad.parcel_id
                    break
                d = cad.geometry_metric.exterior.distance(gp.point_metric)
                if d < best_dist:
                    best_dist = d
                    best_pid = cad.parcel_id
            if best_pid is not None:
                gnss_map[best_pid].append(gp)

    # 3. Municipal join: ID-first (when ID matches AND pin is inside parcel), else point-in-polygon
    muni_map: dict[str, tuple[MunicipalRecord | None, str | None]] = {c.parcel_id: (None, None) for c in cadastral}
    by_id_count = 0
    by_geo_count = 0
    for rec in municipal_records:
        target = cad_by_id.get(rec.claimed_id)
        if target is not None and target.geometry_metric.covers(rec.point_metric):
            by_id_count += 1
            muni_map[target.parcel_id] = (rec, None)
        else:
            # Point-in-polygon fallback
            matched_cad: CadastralRecord | None = None
            if cad_tree is not None:
                for idx in cad_tree.query(rec.point_metric):
                    cand = cadastral[int(idx)]
                    if cand.geometry_metric.covers(rec.point_metric):
                        matched_cad = cand
                        break
            if matched_cad is not None:
                by_geo_count += 1
                muni_map[matched_cad.parcel_id] = (rec, rec.claimed_id)

    stats = {
        "drone_matched": sum(1 for v in drone_map.values() if v is not None),
        "municipal_by_id": by_id_count,
        "municipal_by_geo": by_geo_count,
    }
    return drone_map, gnss_map, muni_map, stats


def compute_parcel_metrics(
    cad: CadastralRecord,
    drone: DroneFeature | None,
    gnss: list[GnssPoint],
    muni: MunicipalRecord | None,
    id_mismatch: str | None,
    cfg: EngineConfig,
) -> ParcelMetrics:
    ac = float(cad.geometry_metric.area)
    pc = float(cad.geometry_metric.length)
    ad = float(drone.geometry_metric.area) if drone else None
    pd = float(drone.geometry_metric.length) if drone else None
    ah = ad if ad is not None else ac
    ph = pd if pd is not None else pc
    am = float(muni.area_m2) if muni else None

    if drone is not None:
        iou = compute_iou(cad.geometry_metric, drone.geometry_metric)
        hd = densified_hausdorff_m(cad.geometry_metric, drone.geometry_metric, cfg.thresholds.densify_step_m)
        cc = cad.geometry_metric.centroid
        dc = drone.geometry_metric.centroid
        co = float(math.hypot(cc.x - dc.x, cc.y - dc.y))
    else:
        iou = None
        hd = None
        co = None

    gc = mean_min_vertex_distance_m(gnss, cad.geometry_metric)
    gd = mean_min_vertex_distance_m(gnss, drone.geometry_metric) if drone else None
    area_diff_pct = (abs(am - ah) / ah * 100.0) if (am is not None and ah > 0) else None
    owner_sim = owner_token_jaccard(cad.owner, muni.owner) if muni else None

    return ParcelMetrics(
        area_cadastral_m2=ac,
        perim_cadastral_m=pc,
        area_drone_m2=ad,
        perim_drone_m=pd,
        area_harmonized_m2=ah,
        perim_harmonized_m=ph,
        area_municipal_m2=am,
        iou=iou,
        hausdorff_m=hd,
        centroid_offset_m=co,
        gnss_fit_m=gc,
        gnss_drone_fit_m=gd,
        area_diff_pct=area_diff_pct,
        owner_similarity=owner_sim,
        id_mismatch=id_mismatch,
    )

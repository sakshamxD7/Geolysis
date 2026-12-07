"""Application state, PostGIS/SQLite persistence, SSE stage streaming, and Demo bundle export."""

from __future__ import annotations

import asyncio
import json
import shutil
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncGenerator

from shapely.geometry import mapping

REPO_ROOT = Path(__file__).resolve().parents[3]
ENGINE_DIR = REPO_ROOT / "packages" / "engine"
SEED_DIR = REPO_ROOT / "data" / "seed"
DEMO_OUT_DIR = REPO_ROOT / "apps" / "web" / "public" / "demo"

if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from geolysis_engine import (  # noqa: E402
    EngineConfig,
    IngestionError,
    load_cadastral,
    load_drone_vectors,
    load_gnss_points,
    load_municipal_records,
    reconcile,
    rescore_parcels,
)
from geolysis_engine.models import (  # noqa: E402
    CadastralRecord,
    DroneFeature,
    GnssPoint,
    MunicipalRecord,
    ReconciledParcel,
    ReconciliationResult,
    STATUS_LABELS,
)

from .db import (  # noqa: E402
    AuditLogModel,
    ConflictLogModel,
    IS_POSTGRES,
    ParcelHistoryModel,
    ParcelModel,
    SessionLocal,
    SourceRecordModel,
    init_db,
)


def _parcel_to_dict(p: ReconciledParcel) -> dict[str, Any]:
    return {
        "parcel_id": p.parcel_id,
        "ulpin_ready_id": p.ulpin_ready_id,
        "block": p.block,
        "owner": p.owner,
        "area_m2": round(p.metrics.area_harmonized_m2, 2),
        "perimeter_m": round(p.metrics.perim_harmonized_m, 2),
        "confidence_score": round(p.confidence_score, 4),
        "status": STATUS_LABELS[p.status],
        "status_code": p.status,
        "primary_issue": p.primary_issue,
        "recommended_action": p.recommended_action,
        "sources": p.sources,
        "hausdorff_m": round(p.metrics.hausdorff_m, 3) if p.metrics.hausdorff_m is not None else None,
        "metrics": {
            "area_cadastral_m2": round(p.metrics.area_cadastral_m2, 2),
            "perim_cadastral_m": round(p.metrics.perim_cadastral_m, 2),
            "area_drone_m2": round(p.metrics.area_drone_m2, 2) if p.metrics.area_drone_m2 is not None else None,
            "perim_drone_m": round(p.metrics.perim_drone_m, 2) if p.metrics.perim_drone_m is not None else None,
            "area_harmonized_m2": round(p.metrics.area_harmonized_m2, 2),
            "perim_harmonized_m": round(p.metrics.perim_harmonized_m, 2),
            "area_municipal_m2": round(p.metrics.area_municipal_m2, 2) if p.metrics.area_municipal_m2 is not None else None,
            "iou": round(p.metrics.iou, 4) if p.metrics.iou is not None else None,
            "hausdorff_m": round(p.metrics.hausdorff_m, 3) if p.metrics.hausdorff_m is not None else None,
            "centroid_offset_m": round(p.metrics.centroid_offset_m, 3) if p.metrics.centroid_offset_m is not None else None,
            "gnss_fit_m": round(p.metrics.gnss_fit_m, 3) if p.metrics.gnss_fit_m is not None else None,
            "gnss_drone_fit_m": round(p.metrics.gnss_drone_fit_m, 3) if p.metrics.gnss_drone_fit_m is not None else None,
            "area_diff_pct": round(p.metrics.area_diff_pct, 2) if p.metrics.area_diff_pct is not None else None,
            "owner_similarity": round(p.metrics.owner_similarity, 3) if p.metrics.owner_similarity is not None else None,
            "id_mismatch": p.metrics.id_mismatch,
        },
        "parts": {
            "geometric": round(p.parts.geometric, 4),
            "attribute": round(p.parts.attribute, 4),
            "source": round(p.parts.source, 4),
            "w1": round(p.parts.w1, 4),
            "w2": round(p.parts.w2, 4),
            "w3": round(p.parts.w3, 4),
            "penalty": round(p.parts.penalty, 4),
            "source_count": p.parts.source_count,
        },
        "conflicts": [
            {
                "kind": c.kind,
                "conflict_type": c.conflict_type,
                "label": c.label,
                "severity": c.severity,
                "penalty": c.penalty,
                "detail": c.detail,
                "other_parcel_id": c.other_parcel_id,
            }
            for c in p.conflicts
        ],
        "municipal_owner": p.municipal.owner if p.municipal else None,
        "municipal_claimed_id": p.municipal.claimed_id if p.municipal else None,
        "municipal_address": p.municipal.address if p.municipal else None,
        "geometries": {
            "harmonized": mapping(p.harmonized_wgs84),
            "cadastral": mapping(p.cadastral.geometry_wgs84),
            "drone": mapping(p.drone.geometry_wgs84) if p.drone else None,
            "gnss": [mapping(pt.point_wgs84) for pt in p.gnss_points],
            "municipal_pin": mapping(p.municipal.point_wgs84) if p.municipal else None,
        },
        "overlaps": [
            {
                "other_parcel_id": ov.parcel_b if ov.parcel_a == p.parcel_id else ov.parcel_a,
                "area_m2": round(ov.area_m2, 2),
                "geometry": mapping(ov.geometry_wgs84),
            }
            for ov in p.overlaps
        ],
    }


class GeolysisService:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.cfg = EngineConfig.from_yaml()
        self.cadastral: list[CadastralRecord] = []
        self.drone: list[DroneFeature] = []
        self.gnss: list[GnssPoint] = []
        self.municipal: list[MunicipalRecord] = []
        self.result: ReconciliationResult | None = None
        self.parcel_map: dict[str, ReconciledParcel] = {}
        self.metadata: dict[str, Any] = {}
        self.run_number: int = 0
        self.batch_applied: int = 0
        self.ortho_variant: str = "drone_orthomosaic.png"
        self.queued_parcels: set[str] = set()

    def startup(self) -> None:
        init_db()
        if not (SEED_DIR / "cadastral.geojson").exists():
            from data.seed.generate import generate_seed_dataset  # type: ignore

            generate_seed_dataset(SEED_DIR)

        self.metadata = json.loads((SEED_DIR / "metadata.json").read_text(encoding="utf-8"))
        self.load_baseline_sources()
        self.run_and_persist(trigger="Initial pipeline run", actor="system", reset_logs=True)
        self.export_demo_bundle()

    def load_baseline_sources(self) -> None:
        self.cadastral = load_cadastral(self.cfg, SEED_DIR / "cadastral.geojson")
        self.drone = load_drone_vectors(self.cfg, SEED_DIR / "drone_vectors.geojson")
        self.gnss = load_gnss_points(self.cfg, SEED_DIR / "gnss_points.csv")
        self.municipal = load_municipal_records(self.cfg, SEED_DIR / "municipal_records.csv")
        self.batch_applied = 0
        self.ortho_variant = "drone_orthomosaic.png"

    def run_and_persist(
        self,
        trigger: str = "Manual sync",
        actor: str = "system",
        reset_logs: bool = False,
    ) -> ReconciliationResult:
        with self._lock:
            res = reconcile(self.cadastral, self.drone, self.gnss, self.municipal, self.cfg)
            self.result = res
            self.parcel_map = {p.parcel_id: p for p in res.parcels}
            self.run_number += 1
            now = datetime.now(timezone.utc)

            with SessionLocal() as db:
                if reset_logs:
                    db.query(ParcelHistoryModel).delete()
                    db.query(ConflictLogModel).delete()
                    db.query(SourceRecordModel).delete()
                    db.query(AuditLogModel).delete()
                    db.query(ParcelModel).delete()
                    db.commit()

                existing_parcels = {row.parcel_id: row for row in db.query(ParcelModel).all()}
                open_conflicts = {
                    row.conflict_key: row
                    for row in db.query(ConflictLogModel).filter(ConflictLogModel.resolved.is_(False)).all()
                }
                active_keys: set[str] = set()

                for p in res.parcels:
                    d = _parcel_to_dict(p)
                    geom_val = f"SRID=4326;{p.harmonized_wgs84.wkt}" if IS_POSTGRES else p.harmonized_wgs84.wkt
                    prev_row = existing_parcels.get(p.parcel_id)
                    status_label = STATUS_LABELS[p.status]

                    if prev_row is None:
                        db.add(
                            ParcelModel(
                                parcel_id=p.parcel_id,
                                ulpin_ready_id=p.ulpin_ready_id,
                                block=p.block,
                                owner=p.owner,
                                geometry=geom_val,
                                geometry_geojson=d["geometries"]["harmonized"],
                                area_m2=d["area_m2"],
                                perimeter_m=d["perimeter_m"],
                                confidence_score=d["confidence_score"],
                                status=status_label,
                                status_code=p.status,
                                primary_issue=p.primary_issue,
                                recommended_action=p.recommended_action,
                                sources=p.sources,
                                metrics=d["metrics"],
                                parts=d["parts"],
                                created_at=now,
                                updated_at=now,
                            )
                        )
                        db.add(
                            ParcelHistoryModel(
                                parcel_id=p.parcel_id,
                                confidence_score=d["confidence_score"],
                                status=status_label,
                                status_code=p.status,
                                primary_issue=p.primary_issue,
                                trigger=trigger,
                                recorded_at=now,
                            )
                        )
                    else:
                        status_changed = prev_row.status_code != p.status
                        score_changed = abs(prev_row.confidence_score - d["confidence_score"]) > 0.001
                        prev_status_code = prev_row.status_code

                        prev_row.owner = p.owner
                        prev_row.geometry = geom_val
                        prev_row.geometry_geojson = d["geometries"]["harmonized"]
                        prev_row.area_m2 = d["area_m2"]
                        prev_row.perimeter_m = d["perimeter_m"]
                        prev_row.confidence_score = d["confidence_score"]
                        prev_row.status = status_label
                        prev_row.status_code = p.status
                        prev_row.primary_issue = p.primary_issue
                        prev_row.recommended_action = p.recommended_action
                        prev_row.sources = p.sources
                        prev_row.metrics = d["metrics"]
                        prev_row.parts = d["parts"]
                        prev_row.updated_at = now

                        if status_changed or score_changed:
                            db.add(
                                ParcelHistoryModel(
                                    parcel_id=p.parcel_id,
                                    confidence_score=d["confidence_score"],
                                    status=status_label,
                                    status_code=p.status,
                                    primary_issue=p.primary_issue,
                                    trigger=trigger,
                                    recorded_at=now,
                                )
                            )
                        if status_changed:
                            db.add(
                                AuditLogModel(
                                    recorded_at=now,
                                    actor=actor,
                                    parcel_id=p.parcel_id,
                                    from_status=prev_status_code,
                                    to_status=p.status,
                                    summary=None,
                                    trigger=trigger,
                                )
                            )

                    # Replace source records idempotently for this parcel
                    if reset_logs:
                        db.add(
                            SourceRecordModel(
                                parcel_id=p.parcel_id,
                                source_type="cadastral",
                                raw_geometry_geojson=d["geometries"]["cadastral"],
                                raw_area_m2=d["metrics"]["area_cadastral_m2"],
                                raw_attributes={"owner": p.owner, "block": p.block},
                                ingested_at=now,
                            )
                        )
                        if p.drone:
                            db.add(
                                SourceRecordModel(
                                    parcel_id=p.parcel_id,
                                    source_type="drone",
                                    raw_geometry_geojson=d["geometries"]["drone"],
                                    raw_area_m2=d["metrics"]["area_drone_m2"],
                                    raw_attributes={"feature_idx": p.drone.feature_idx},
                                    ingested_at=now,
                                )
                            )
                        if p.municipal:
                            db.add(
                                SourceRecordModel(
                                    parcel_id=p.parcel_id,
                                    source_type="municipal",
                                    raw_geometry_geojson=d["geometries"]["municipal_pin"],
                                    raw_area_m2=d["metrics"]["area_municipal_m2"],
                                    raw_attributes={
                                        "claimed_id": p.municipal.claimed_id,
                                        "owner": p.municipal.owner,
                                        "address": p.municipal.address,
                                    },
                                    ingested_at=now,
                                )
                            )

                    for c in p.conflicts:
                        ckey = f"{p.parcel_id}|{c.kind}|{c.other_parcel_id or ''}"
                        active_keys.add(ckey)
                        if ckey not in open_conflicts:
                            db.add(
                                ConflictLogModel(
                                    conflict_key=ckey,
                                    parcel_id=p.parcel_id,
                                    conflict_type=c.conflict_type,
                                    kind=c.kind,
                                    label=c.label,
                                    severity=c.severity,
                                    details={"detail": c.detail, "penalty": c.penalty, "other": c.other_parcel_id},
                                    detected_at=now,
                                    resolved=False,
                                )
                            )

                for ckey, row in open_conflicts.items():
                    if ckey not in active_keys:
                        row.resolved = True
                        row.resolved_at = now
                        row.resolved_by = trigger

                s = res.summary
                db.add(
                    AuditLogModel(
                        recorded_at=now,
                        actor=actor,
                        parcel_id=None,
                        from_status=None,
                        to_status=None,
                        summary=(
                            f"Pipeline run #{self.run_number}: {s.total_parcels} parcels classified "
                            f"({s.green_count} Green, {s.yellow_count} Yellow, {s.red_count} Red)"
                        ),
                        trigger=trigger,
                    )
                )
                db.commit()
            return res

    def build_geojson_payload(self, result: ReconciliationResult | None = None) -> dict[str, Any]:
        res = result or self.result
        assert res is not None
        features: list[dict[str, Any]] = []
        for p in res.parcels:
            d = _parcel_to_dict(p)
            features.append(
                {
                    "type": "Feature",
                    "id": p.parcel_id,
                    "properties": {
                        "parcel_id": p.parcel_id,
                        "ulpin_ready_id": p.ulpin_ready_id,
                        "block": p.block,
                        "owner": p.owner,
                        "area_m2": d["area_m2"],
                        "perimeter_m": d["perimeter_m"],
                        "confidence_score": d["confidence_score"],
                        "status": d["status"],
                        "status_code": d["status_code"],
                        "primary_issue": d["primary_issue"],
                        "recommended_action": d["recommended_action"],
                        "sources": d["sources"],
                        "metrics": d["metrics"],
                        "parts": d["parts"],
                        "conflicts": d["conflicts"],
                        "municipal_owner": d["municipal_owner"],
                        "municipal_claimed_id": d["municipal_claimed_id"],
                        "municipal_address": d["municipal_address"],
                        "cadastral_geom": d["geometries"]["cadastral"],
                        "drone_geom": d["geometries"]["drone"],
                        "gnss_points": d["geometries"]["gnss"],
                        "municipal_pin": d["geometries"]["municipal_pin"],
                        "overlaps": d["overlaps"],
                        "centroid": [
                            round(p.cadastral.geometry_wgs84.centroid.x, 7),
                            round(p.cadastral.geometry_wgs84.centroid.y, 7),
                        ],
                    },
                    "geometry": d["geometries"]["cadastral"],
                }
            )

        overlap_features = [
            {
                "type": "Feature",
                "properties": {
                    "parcel_a": ov.parcel_a,
                    "parcel_b": ov.parcel_b,
                    "area_m2": round(ov.area_m2, 2),
                },
                "geometry": mapping(ov.geometry_wgs84),
            }
            for ov in res.overlap_pairs
        ]

        deviation_features = [
            {
                "type": "Feature",
                "properties": {
                    "parcel_id": dv.parcel_id,
                    "distance_m": round(dv.distance_m, 2),
                    "severity": dv.severity,
                },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [list(dv.start_wgs84), list(dv.end_wgs84)],
                },
            }
            for dv in res.deviation_vectors
        ]

        return {
            "type": "FeatureCollection",
            "metadata": {
                **self.metadata,
                "run_number": self.run_number,
                "batch_applied": self.batch_applied,
                "ortho_variant": self.ortho_variant,
                "summary": self._summary_dict(res),
            },
            "features": features,
            "overlaps": {"type": "FeatureCollection", "features": overlap_features},
            "deviations": {"type": "FeatureCollection", "features": deviation_features},
        }

    def _summary_dict(self, res: ReconciliationResult) -> dict[str, Any]:
        s = res.summary
        return {
            "total_parcels": s.total_parcels,
            "green_count": s.green_count,
            "yellow_count": s.yellow_count,
            "red_count": s.red_count,
            "mean_confidence": round(s.mean_confidence, 4),
            "issue_counts": s.issue_counts,
            "total_conflicts": s.total_conflicts,
            "overlap_count": s.overlap_count,
            "cadastral_count": s.cadastral_count,
            "drone_count": s.drone_count,
            "gnss_count": s.gnss_count,
            "municipal_count": s.municipal_count,
            "drone_matched_count": s.drone_matched_count,
            "municipal_by_id_count": s.municipal_by_id_count,
            "municipal_by_geo_count": s.municipal_by_geo_count,
            "valid_geometries_count": s.valid_geometries_count,
            "engine_ms": round(s.engine_ms, 2),
            "run_number": self.run_number,
            "batch_applied": self.batch_applied,
            "ortho_variant": self.ortho_variant,
        }

    def stats(self) -> dict[str, Any]:
        assert self.result is not None
        return self._summary_dict(self.result)

    def preview_score(self, overrides: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter()
        assert self.result is not None
        preview_cfg = EngineConfig.from_yaml() if overrides.get("reset") else self.cfg.with_overrides(overrides)
        rescored = rescore_parcels(self.result.parcels, preview_cfg)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        green_n = sum(1 for p in rescored if p.status == "G")
        yellow_n = sum(1 for p in rescored if p.status == "Y")
        red_n = sum(1 for p in rescored if p.status == "R")
        mean_conf = sum(p.confidence_score for p in rescored) / max(1, len(rescored))
        issue_counts: dict[str, int] = {}
        for p in rescored:
            for c in p.conflicts:
                issue_counts[c.label] = issue_counts.get(c.label, 0) + 1

        return {
            "preview": True,
            "config": preview_cfg.to_dict(),
            "elapsed_ms": round(elapsed_ms, 2),
            "summary": {
                "total_parcels": len(rescored),
                "green_count": green_n,
                "yellow_count": yellow_n,
                "red_count": red_n,
                "mean_confidence": round(mean_conf, 4),
                "issue_counts": issue_counts,
                "total_conflicts": sum(issue_counts.values()),
            },
            "parcels": [
                {
                    "parcel_id": p.parcel_id,
                    "confidence_score": round(p.confidence_score, 4),
                    "status": STATUS_LABELS[p.status],
                    "status_code": p.status,
                    "primary_issue": p.primary_issue,
                    "recommended_action": p.recommended_action,
                    "parts": {
                        "geometric": round(p.parts.geometric, 4),
                        "attribute": round(p.parts.attribute, 4),
                        "source": round(p.parts.source, 4),
                        "w1": round(p.parts.w1, 4),
                        "w2": round(p.parts.w2, 4),
                        "w3": round(p.parts.w3, 4),
                        "penalty": round(p.parts.penalty, 4),
                        "source_count": p.parts.source_count,
                    },
                    "conflicts": [
                        {
                            "kind": c.kind,
                            "conflict_type": c.conflict_type,
                            "label": c.label,
                            "severity": c.severity,
                            "penalty": c.penalty,
                            "detail": c.detail,
                            "other_parcel_id": c.other_parcel_id,
                        }
                        for c in p.conflicts
                    ],
                }
                for p in rescored
            ],
        }

    def apply_batch(self, batch_no: int) -> dict[str, Any]:
        with self._lock:
            if batch_no not in (1, 2, 3):
                raise ValueError("Batch number must be 1, 2, or 3.")
            if batch_no <= self.batch_applied:
                raise ValueError(f"Batch {batch_no} has already been applied.")
            if batch_no != self.batch_applied + 1:
                raise ValueError(f"Please apply batch {self.batch_applied + 1} next.")

            before_status = {p.parcel_id: p.status for p in self.result.parcels} if self.result else {}
            before_counts = self.stats()
            bdir = SEED_DIR / "batches"

            if batch_no == 1:
                self.drone = load_drone_vectors(self.cfg, bdir / "batch_1_drone_vectors.geojson")
                self.gnss = load_gnss_points(self.cfg, bdir / "batch_1_gnss_points.csv")
                self.ortho_variant = "batch_1_orthomosaic.png"
                trigger = "Field re-survey batch 1 (orthomosaic re-georeferenced with GNSS control)"
            elif batch_no == 2:
                self.municipal = load_municipal_records(self.cfg, bdir / "batch_2_municipal_records.csv")
                trigger = "Municipal register update (area and survey number corrections)"
            else:
                self.cadastral = load_cadastral(self.cfg, bdir / "batch_3_cadastral.geojson")
                trigger = "Boundary re-survey batch 2 (three encroachments corrected on cadastral sheet)"

            self.batch_applied = batch_no
            res = self.run_and_persist(trigger=trigger, actor="system", reset_logs=False)
            improved = [
                p.parcel_id
                for p in res.parcels
                if before_status.get(p.parcel_id) in ("R", "Y") and p.status == "G"
            ]
            changed = [
                p.parcel_id for p in res.parcels if before_status.get(p.parcel_id) != p.status
            ]
            after_counts = self.stats()
            return {
                "batch_no": batch_no,
                "trigger": trigger,
                "before": before_counts,
                "after": after_counts,
                "changed_parcels": changed,
                "improved_to_green": improved,
                "geojson": self.build_geojson_payload(res),
            }

    def ingest_source(self, source_type: str, filename: str, raw_bytes: bytes) -> dict[str, Any]:
        st = source_type.lower()
        with self._lock:
            if st == "cadastral":
                self.cadastral = load_cadastral(self.cfg, raw_bytes=raw_bytes, filename=filename)
                count = len(self.cadastral)
            elif st == "drone":
                self.drone = load_drone_vectors(self.cfg, raw_bytes=raw_bytes, filename=filename)
                count = len(self.drone)
            elif st == "gnss":
                self.gnss = load_gnss_points(self.cfg, raw_bytes=raw_bytes, filename=filename)
                count = len(self.gnss)
            elif st == "municipal":
                self.municipal = load_municipal_records(self.cfg, raw_bytes=raw_bytes, filename=filename)
                count = len(self.municipal)
            else:
                raise IngestionError(f"Unknown source_type '{source_type}'. Expected cadastral, drone, gnss, or municipal.")

            res = self.run_and_persist(trigger=f"Ingested {st}: {filename}", actor="official", reset_logs=False)
            return {
                "source_type": st,
                "filename": filename,
                "records_loaded": count,
                "summary": self._summary_dict(res),
            }

    def queue_resurvey(self, parcel_id: str, actor: str = "reviewer") -> dict[str, Any]:
        with self._lock:
            if parcel_id not in self.parcel_map:
                raise KeyError(parcel_id)
            self.queued_parcels.add(parcel_id)
            now = datetime.now(timezone.utc)
            with SessionLocal() as db:
                db.add(
                    AuditLogModel(
                        recorded_at=now,
                        actor=actor,
                        parcel_id=parcel_id,
                        from_status=None,
                        to_status=None,
                        summary=f"Queued {parcel_id} for field re-survey",
                        trigger="Manual review",
                    )
                )
                db.commit()
            return {"parcel_id": parcel_id, "queued": True}

    async def stream_reconciliation(self) -> AsyncGenerator[str, None]:
        """
        Server-Sent Events generator running real reconciliation and streaming the 7 stages
        with realistic visual pacing so frontend animation stays synchronized with engine output.
        """
        events: list[tuple[int, str, float, dict[str, Any]]] = []

        def on_stage(idx: int, name: str, ms: float, data: dict[str, Any]) -> None:
            events.append((idx, name, ms, data))

        with self._lock:
            res = reconcile(
                self.cadastral,
                self.drone,
                self.gnss,
                self.municipal,
                self.cfg,
                stage_callback=on_stage,
            )
            self.result = res
            self.parcel_map = {p.parcel_id: p for p in res.parcels}
            # Persist run to DB
            self.run_and_persist(trigger="Pipeline reconciliation run", actor="system", reset_logs=False)

        s = res.summary
        # Visual floor durations (seconds) matching Section 4.1 (~11s total)
        visual_dwells = [2.4, 1.4, 0.85, 1.8, 1.6, 2.1, 0.5]
        logs_by_stage = [
            [
                ("ingest", f"cadastral.geojson · {s.cadastral_count} polygons · EPSG:32643", None),
                ("ingest", f"drone_vectors.geojson · {s.drone_count} polygons · EPSG:32643", None),
                ("ingest", f"gnss_points.csv · {s.gnss_count} points · EPSG:4326", None),
                ("ingest", f"municipal_records.csv · {s.municipal_count} records · attributes only", None),
            ],
            [
                ("geo", "reproject to EPSG:4326 for storage, EPSG:32643 for area and perimeter", None),
                ("geo", f"validated {s.valid_geometries_count} of {s.cadastral_count} cadastral geometries", None),
            ],
            [
                ("db", "schema ready: parcels, source_records, conflict_logs", None),
                (
                    "db",
                    f"{s.cadastral_count + s.drone_count + s.gnss_count + s.municipal_count} source rows committed",
                    None,
                ),
            ],
            [
                ("geoai", "IoU matching of unlabeled drone polygons to cadastral parcels", None),
                ("geoai", f"{s.drone_matched_count} of {s.drone_count} drone polygons matched", None),
                ("geoai", f"municipal join: {s.municipal_by_id_count} by ID, {s.municipal_by_geo_count} by location", None),
            ],
            [
                (
                    "conflict",
                    f"overlap {s.issue_counts.get('Overlap', 0)} · boundary deviation {s.issue_counts.get('Boundary deviation', 0)}",
                    None,
                ),
                (
                    "conflict",
                    f"area {s.issue_counts.get('Area mismatch', 0)} · owner {s.issue_counts.get('Owner mismatch', 0)} · survey no. {s.issue_counts.get('Survey no. mismatch', 0)} · gaps {s.issue_counts.get('Missing municipal record', 0) + s.issue_counts.get('No drone coverage', 0)}",
                    None,
                ),
            ],
            [
                (
                    "score",
                    f"weights {self.cfg.weights.normalized()[0]:.2f} / {self.cfg.weights.normalized()[1]:.2f} / {self.cfg.weights.normalized()[2]:.2f} · green >= {self.cfg.thresholds.green:.2f} · red < {self.cfg.thresholds.red:.2f}",
                    None,
                ),
                ("score", f"{s.green_count} verified · {s.yellow_count} minor · {s.red_count} major", "ok"),
            ],
            [
                ("done", f"reconciled in {s.engine_ms:.1f} ms engine time", "ok"),
            ],
        ]

        for idx, name, ms, data in events:
            payload = {
                "stage": idx,
                "name": name,
                "engine_stage_ms": round(ms, 2),
                "data": data,
                "logs": logs_by_stage[idx] if idx < len(logs_by_stage) else [],
                "summary": self._summary_dict(res) if idx >= 5 else None,
            }
            yield f"event: stage\ndata: {json.dumps(payload)}\n\n"
            await asyncio.sleep(visual_dwells[idx] if idx < len(visual_dwells) else 0.5)

        complete_payload = {
            "summary": self._summary_dict(res),
            "geojson": self.build_geojson_payload(res),
        }
        yield f"event: complete\ndata: {json.dumps(complete_payload)}\n\n"

    def export_demo_bundle(self) -> None:
        """
        Precompute offline Demo Mode assets under apps/web/public/demo/ so the frontend
        works identically with the network unplugged (Section 9).
        """
        DEMO_OUT_DIR.mkdir(parents=True, exist_ok=True)
        # Copy baseline & batch-1 orthomosaic PNGs
        shutil.copy2(SEED_DIR / "drone_orthomosaic.png", DEMO_OUT_DIR / "drone_orthomosaic.png")
        shutil.copy2(SEED_DIR / "batches" / "batch_1_orthomosaic.png", DEMO_OUT_DIR / "batch_1_orthomosaic.png")

        # Export baseline GeoJSON
        base_geojson = self.build_geojson_payload(self.result)
        (DEMO_OUT_DIR / "parcels.geojson").write_text(json.dumps(base_geojson), encoding="utf-8")

        # Export 3 cumulative batch GeoJSONs using a fresh in-memory run so server state is unaffected
        bdir = SEED_DIR / "batches"
        cad0 = load_cadastral(self.cfg, SEED_DIR / "cadastral.geojson")
        dro1 = load_drone_vectors(self.cfg, bdir / "batch_1_drone_vectors.geojson")
        gnss1 = load_gnss_points(self.cfg, bdir / "batch_1_gnss_points.csv")
        muni0 = load_municipal_records(self.cfg, SEED_DIR / "municipal_records.csv")
        r1 = reconcile(cad0, dro1, gnss1, muni0, self.cfg)

        muni2 = load_municipal_records(self.cfg, bdir / "batch_2_municipal_records.csv")
        r2 = reconcile(cad0, dro1, gnss1, muni2, self.cfg)

        cad3 = load_cadastral(self.cfg, bdir / "batch_3_cadastral.geojson")
        r3 = reconcile(cad3, dro1, gnss1, muni2, self.cfg)

        batches_payload = {
            "batches": [
                {
                    "batch_no": 1,
                    "name": "Field re-survey batch 1",
                    "description": "Orthomosaic re-georeferenced with GNSS control",
                    "ortho_variant": "batch_1_orthomosaic.png",
                    "geojson": self.build_geojson_payload(r1),
                },
                {
                    "batch_no": 2,
                    "name": "Municipal register update",
                    "description": "Area and survey number corrections",
                    "ortho_variant": "batch_1_orthomosaic.png",
                    "geojson": self.build_geojson_payload(r2),
                },
                {
                    "batch_no": 3,
                    "name": "Boundary re-survey batch 2",
                    "description": "Three encroachments corrected on the cadastral sheet",
                    "ortho_variant": "batch_1_orthomosaic.png",
                    "geojson": self.build_geojson_payload(r3),
                },
            ]
        }
        (DEMO_OUT_DIR / "batches.json").write_text(json.dumps(batches_payload), encoding="utf-8")

        # Export shared scoring test vectors for Python<->TypeScript parity tests
        sample_ids = [p.parcel_id for p in self.result.parcels[:10]]
        for p in self.result.parcels:
            if p.conflicts and p.parcel_id not in sample_ids:
                sample_ids.append(p.parcel_id)
                if len(sample_ids) >= 25:
                    break
        vectors = [_parcel_to_dict(self.parcel_map[pid]) for pid in sample_ids]
        (DEMO_OUT_DIR / "scoring_vectors.json").write_text(json.dumps(vectors, indent=2), encoding="utf-8")


service = GeolysisService()

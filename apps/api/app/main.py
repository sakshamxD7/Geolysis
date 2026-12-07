"""FastAPI application entrypoint for Geolysis."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from fastapi.staticfiles import StaticFiles

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from geolysis_engine import EngineConfig, IngestionError
from geolysis_engine.models import STATUS_LABELS

from .db import AuditLogModel, ConflictLogModel, ParcelHistoryModel, SessionLocal
from .schemas import ConfigUpdateRequest
from .service import SEED_DIR, _parcel_to_dict, service


@asynccontextmanager
async def lifespan(app: FastAPI):
    service.startup()
    yield


app = FastAPI(
    title="Geolysis GeoAI API",
    version="1.0.0",
    description="Multi-source land-parcel reconciliation, conflict detection, and confidence scoring API.",
    lifespan=lifespan,
)

app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "run_number": service.run_number, "batch_applied": service.batch_applied}


@app.post("/api/v1/ingest/{source_type}")
async def ingest_source(source_type: str, file: UploadFile = File(...)) -> dict[str, Any]:
    raw_bytes = await file.read()
    try:
        return service.ingest_source(source_type, file.filename or f"{source_type}.dat", raw_bytes)
    except IngestionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/v1/parcels")
def list_parcels(
    status: str | None = Query(default=None, description="Filter by Green/Yellow/Red or G/Y/R"),
    search: str | None = Query(default=None),
) -> list[dict[str, Any]]:
    assert service.result is not None
    items = service.result.parcels
    if status:
        st = status.strip().upper()
        if st in ("GREEN", "G"):
            items = [p for p in items if p.status == "G"]
        elif st in ("YELLOW", "Y"):
            items = [p for p in items if p.status == "Y"]
        elif st in ("RED", "R"):
            items = [p for p in items if p.status == "R"]
    if search:
        q = search.strip().lower()
        items = [p for p in items if q in p.parcel_id.lower()]
    return [
        {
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
            "sources": p.sources,
            "hausdorff_m": round(p.metrics.hausdorff_m, 3) if p.metrics.hausdorff_m is not None else None,
        }
        for p in items
    ]


@app.get("/api/v1/parcels.geojson")
def parcels_geojson() -> JSONResponse:
    return JSONResponse(content=service.build_geojson_payload())


@app.get("/api/v1/parcels/{parcel_id}")
def get_parcel(parcel_id: str) -> dict[str, Any]:
    p = service.parcel_map.get(parcel_id.upper())
    if not p:
        raise HTTPException(status_code=404, detail=f"Parcel '{parcel_id}' not found.")
    data = _parcel_to_dict(p)
    data["queued"] = p.parcel_id in service.queued_parcels
    return data


@app.get("/api/v1/parcels/{parcel_id}/history")
def get_parcel_history(parcel_id: str) -> list[dict[str, Any]]:
    pid = parcel_id.upper()
    if pid not in service.parcel_map:
        raise HTTPException(status_code=404, detail=f"Parcel '{parcel_id}' not found.")
    with SessionLocal() as db:
        rows = (
            db.query(ParcelHistoryModel)
            .filter(ParcelHistoryModel.parcel_id == pid)
            .order_by(ParcelHistoryModel.id.desc())
            .all()
        )
        return [
            {
                "id": r.id,
                "parcel_id": r.parcel_id,
                "confidence_score": r.confidence_score,
                "status": r.status,
                "status_code": r.status_code,
                "primary_issue": r.primary_issue,
                "trigger": r.trigger,
                "recorded_at": r.recorded_at.isoformat(),
            }
            for r in rows
        ]


@app.post("/api/v1/parcels/{parcel_id}/queue")
def queue_parcel_resurvey(parcel_id: str) -> dict[str, Any]:
    try:
        return service.queue_resurvey(parcel_id.upper())
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Parcel '{parcel_id}' not found.") from exc


@app.post("/api/v1/sync")
def sync_pipeline() -> dict[str, Any]:
    res = service.run_and_persist(trigger="Manual re-sync", actor="official", reset_logs=False)
    return {
        "summary": service.stats(),
        "geojson": service.build_geojson_payload(res),
    }


@app.get("/api/v1/conflicts")
def list_conflicts(resolved: bool | None = Query(default=None)) -> list[dict[str, Any]]:
    with SessionLocal() as db:
        q = db.query(ConflictLogModel)
        if resolved is not None:
            q = q.filter(ConflictLogModel.resolved.is_(resolved))
        rows = q.order_by(ConflictLogModel.resolved.asc(), ConflictLogModel.id.asc()).all()
        return [
            {
                "id": r.id,
                "parcel_id": r.parcel_id,
                "conflict_type": r.conflict_type,
                "kind": r.kind,
                "label": r.label,
                "severity": r.severity,
                "details": r.details,
                "detected_at": r.detected_at.isoformat(),
                "resolved": r.resolved,
                "resolved_at": r.resolved_at.isoformat() if r.resolved_at else None,
                "resolved_by": r.resolved_by,
            }
            for r in rows
        ]


@app.get("/api/v1/stats")
def get_stats() -> dict[str, Any]:
    return service.stats()


@app.get("/api/v1/config")
def get_config() -> dict[str, Any]:
    return service.cfg.to_dict()


@app.put("/api/v1/config")
def update_config(req: ConfigUpdateRequest) -> dict[str, Any]:
    if req.reset:
        service.cfg = EngineConfig.from_yaml()
    else:
        service.cfg = service.cfg.with_overrides(req.model_dump(exclude_none=True))
    res = service.run_and_persist(trigger="Engine config updated", actor="official", reset_logs=False)
    return {
        "config": service.cfg.to_dict(),
        "summary": service._summary_dict(res),
        "geojson": service.build_geojson_payload(res),
    }


@app.post("/api/v1/preview-score")
def preview_score(req: ConfigUpdateRequest) -> dict[str, Any]:
    return service.preview_score(req.model_dump(exclude_none=True))


@app.get("/api/v1/batches")
def list_batches() -> dict[str, Any]:
    return {
        "batch_applied": service.batch_applied,
        "batches": service.metadata.get("batches", []),
    }


@app.post("/api/v1/batches/{batch_no}/apply")
def apply_batch(batch_no: int) -> dict[str, Any]:
    try:
        return service.apply_batch(batch_no)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/v1/audit")
def get_audit_trail() -> list[dict[str, Any]]:
    with SessionLocal() as db:
        rows = db.query(AuditLogModel).order_by(AuditLogModel.id.desc()).limit(200).all()
        return [
            {
                "id": r.id,
                "recorded_at": r.recorded_at.isoformat(),
                "actor": r.actor,
                "parcel_id": r.parcel_id,
                "from_status": r.from_status,
                "to_status": r.to_status,
                "summary": r.summary,
                "trigger": r.trigger,
            }
            for r in rows
        ]


@app.get("/api/v1/runs/stream")
async def stream_runs() -> StreamingResponse:
    return StreamingResponse(
        service.stream_reconciliation(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/v1/orthomosaic/{filename}")
def get_orthomosaic(filename: str) -> FileResponse:
    allowed = {
        "drone_orthomosaic.png": SEED_DIR / "drone_orthomosaic.png",
        "batch_1_orthomosaic.png": SEED_DIR / "batches" / "batch_1_orthomosaic.png",
    }
    path = allowed.get(filename)
    if not path or not path.exists():
        raise HTTPException(status_code=404, detail="Orthomosaic image not found.")
    return FileResponse(path, media_type="image/png")
# Serve React frontend (single Render deployment)
FRONTEND_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"

if FRONTEND_DIST.exists():
    app.mount(
        "/assets",
        StaticFiles(directory=FRONTEND_DIST / "assets"),
        name="assets",
    )

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        requested_file = FRONTEND_DIST / full_path

        if requested_file.is_file():
            return FileResponse(requested_file)

        return FileResponse(FRONTEND_DIST / "index.html")
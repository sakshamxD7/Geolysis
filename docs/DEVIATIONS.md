# Deviations & Additions Log

This document records all intentional differences between `Geolysis_Master_PRD.md`, the Master Build Prompt, and the delivered implementation.

## 1. PRD vs. Master Build Prompt Resolutions
- **WebGIS Map Library (PRD §13 vs. Prompt §2):** PRD §13 lists `Leaflet / Mapbox GL`. Per Prompt §2, the frontend uses **MapLibre GL JS v4** (open-source WebGL fork, zero token required) with a 100% local style and locally generated orthomosaic PNG overlay.
- **Conflict Taxonomy (`ConflictLog`, PRD §9 vs. Prompt §5.3):** PRD §9 defines `conflict_type` as `overlap / boundary_deviation / attribute_mismatch`. Per Prompt §5.3, `source_gap` is added for coverage gaps (e.g., `No drone coverage`), alongside a finer `kind` column (`overlap`, `dev`, `area`, `owner`, `id`, `missing`, `nodrone`).
- **ML Scope (PRD §13 vs. Prompt §2 & PRD §16):** PyTorch is omitted from runtime dependencies in favor of deterministic computational geometry (Shapely 2, pyproj, scikit-learn calibration helpers) per PRD §16 ("Start with rule-based + statistical validation; layer ML incrementally") and Prompt §2.
- **Database Fallback for Local Dev:** `apps/api/app/db.py` uses **PostgreSQL + PostGIS (GeoAlchemy2)** via `docker-compose.yml` (`make demo`), and automatically falls back to local SQLite (`geolysis_local.db`) when `DATABASE_URL` is unset so `make dev` works out-of-the-box on machines without Docker.

## 2. API Additions Beyond PRD §14
- `GET /api/v1/parcels.geojson` — Gzipped GeoJSON FeatureCollection containing all parcel geometries, per-source overlays, overlap slivers, deviation vectors, and region summary for single-roundtrip WebGL rendering.
- `GET /api/v1/config` & `PUT /api/v1/config` — Read and update runtime `EngineConfig` (`w1`, `w2`, `w3`, status thresholds, tolerances).
- `POST /api/v1/preview-score` — Non-persistent live re-scoring endpoint (< 10 ms measured) used by the Engine Tuning sliders.
- `GET /api/v1/batches` & `POST /api/v1/batches/{n}/apply` — Deterministic 3-stage update ingestion loop for the live demo.
- `GET /api/v1/audit` — Full region and parcel-level audit trail (NFR-5).
- `GET /api/v1/runs/stream` — Server-Sent Events (SSE) stream emitting the 7 reconciliation stages with measured engine timings and console telemetry.
- `POST /api/v1/parcels/{parcel_id}/queue` — Records manual field re-survey queueing into the audit log.
- `GET /api/v1/orthomosaic/{filename}` — Serves the locally generated synthetic drone orthomosaic PNGs without external tile servers.

## 3. UI & Tooling Notes
- **Offline Demo Mode (Prompt §9):** If `/api/v1/parcels.geojson` is unreachable, the React frontend automatically activates **Demo Mode** (indicated by a `Demo mode` badge in the header), loading `public/demo/parcels.geojson`, `public/demo/batches.json`, and local PNG orthomosaics, and executing the TypeScript port (`src/lib/scoring.ts`) of the Python scoring formula.
- **UI Mockup Generation (Prompt §0.2):** `docs/design/mockup_detail_overlap.jpg` (View b) and `docs/design/mockup_reconciliation_anim.jpg` (View c) were generated with the image-generation tool. Generation for View (a) returned transient `HTTP 503` server capacity errors from `gemini-3.1-flash-image` after retry; `Geolysis Reference Prototype.html` served as the floor reference for the Overview view, and verified browser screenshots at 1440×900 and 1920×1080 are stored alongside in `docs/design/`.
- **Rasterio / GDAL on Windows:** `data/seed/generate.py` writes a valid GeoTIFF (`drone_orthomosaic.tif`) with standard GeoKey directory tags (`EPSG:32643`) via Pillow/NumPy so seed generation works without native GDAL binaries on Windows, while `apps/api/Dockerfile` installs `libgdal-dev` and `gdal-bin` for Linux/Docker deployments.

# Geolysis — GeoAI-Powered Parcel Intelligence Platform

> **Intelligence. Validation. Trust.**  
> **Team Obsidian** · Smart India Hackathon 2026

Geolysis ingests four fragmented land-parcel datasets—**cadastral polygons**, **drone orthomosaic & derived boundaries**, **GNSS survey points**, and **municipal property records**—reconciles them into one standardized spatial layer, flags geometric and attribute conflicts, and assigns every parcel a transparent **0–1 confidence score** (**Green** Verified / **Yellow** Minor conflict / **Red** Major conflict) with a plain-language primary issue and recommended action.

> **Honesty & Scope Notice**
> - **Synthetic data only:** All parcel IDs (`KH-XXXX`), owner names, coordinates, and orthomosaics in this repository are synthetically generated for an illustrative village block near Jaipur district. Nothing represents real land records or real owners.
> - **No legal adjudication:** Geolysis flags conflicts and recommends field/record verification steps; it never decides ownership or settles disputes.
> - **Interoperability status:** Data structures include `ulpin_ready_id` placeholders (`SYN-RJ-...`) showing ULPIN/NAKSHA/Land Stack mapping readiness—no live government API integration is claimed.
> - **Target KPIs:** PRD §15 figures (60–70% verification speed-up, 30–40% cost reduction, 90%+ accuracy uplift) are feasibility-analysis targets, not live field measurements. The **Engine time** KPI in the UI displays the actual measured pass duration.

---

## Architecture

```text
  [Cadastral GeoJSON]  [Drone Vectors + GeoTIFF]  [GNSS CSV]  [Municipal CSV]
           \                      |                   |              /
            +---------------------+-------------------+-------------+
                                  |
                                  v
              packages/engine (Pure Python · Shapely 2 · pyproj)
              1. Ingestion & Validation (FR-1..FR-5)
              2. Geo-processing: EPSG:4326 <-> EPSG:32643, Cleaning (FR-6..FR-8)
              3. GeoAI Spatial Matching: Max-IoU Drone, ID/PIP Municipal, Hausdorff (FR-9..FR-12)
              4. Conflict Engine: Overlaps, Deviations, Attributes, Coverage Gaps (FR-13..FR-16)
              5. Confidence Engine: Weighted Score + G/Y/R Classification (FR-17..FR-19)
                                  |
                                  v
              apps/api (FastAPI · SQLAlchemy 2 · GeoAlchemy2 / PostGIS)
              - REST + Gzipped GeoJSON + SSE /api/v1/runs/stream + <100ms Preview
                                  |
                                  v
              apps/web (React 18 · Vite · TypeScript · MapLibre GL JS · Zustand)
              - WebGL map (zero external tiles), TanStack Table, D3 Donut, Offline Demo Mode
```

---

## Quick Start

### Option 1: Docker Compose (Web + FastAPI + PostGIS)

```bash
cp .env.example .env
make demo
# WebGIS: http://localhost:3000 | API Docs: http://localhost:8000/docs
```

### Option 2: Local Development (No Docker Required)

Uses local SQLite fallback (`apps/api/geolysis_local.db`) automatically when `DATABASE_URL` is unset:

```bash
# Terminal 1 — FastAPI backend (auto-seeds 238 synthetic parcels on startup)
set PYTHONPATH=packages/engine;apps/api
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000

# Terminal 2 — React + Vite WebGIS frontend
cd apps/web
npm install
npm run dev
# Open http://localhost:5173
```

### Offline Demo Mode

If the API is unreachable or the network is unplugged, the frontend automatically switches to **Demo mode** (badge shown in header), loading precomputed assets from `apps/web/public/demo/` and running the TypeScript port of the engine's scoring formula (`apps/web/src/lib/scoring.ts`) so all 3 sync batches, tuning sliders, search, and guided tour continue working.

---

## Verification & Tests

```bash
# 1. Pure-Python engine unit tests (planted conflict counts, batch Red 23->17->12->6, idempotency)
python packages/engine/tests/test_engine.py -v

# 2. FastAPI integration tests
python apps/api/tests/test_api.py -v

# 3. Frontend Playwright smoke test & demo recording
cd apps/web && npx playwright test
npx tsx scripts/record_demo.ts   # saves docs/demo.webm
```

---

## Repository Layout

```text
geolysis-platform/
  apps/
    api/          # FastAPI app, SQLAlchemy/GeoAlchemy2 models, SSE stream, tests
    web/          # React 18, MapLibre GL JS, Zustand, TanStack Table, D3, Playwright
  packages/
    engine/       # Pure-Python GeoAI reconciliation engine, config.yaml, unit tests
  data/
    seed/         # Deterministic Jaipur village-block generator + synthetic files + 3 batches
  docs/
    design/       # UI mockups & verification screenshots
    DEVIATIONS.md # PRD vs Prompt deviations & additions
    DEMO_SCRIPT.md# 3-minute presentation talk track
  scripts/        # Playwright demo walkthrough recorder
```

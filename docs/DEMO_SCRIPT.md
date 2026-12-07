# Geolysis — 3-Minute Live Demo Script

**Team Obsidian | Smart India Hackathon 2026**  
**Tagline:** *Intelligence. Validation. Trust.*

> **Honesty reminder:** All parcel IDs (`KH-XXXX`), owner names, boundaries, and orthomosaics in this demo are **synthetic and illustrative** for a sample village block near Jaipur district. ULPIN identifiers (`SYN-RJ-...`) are mapping-ready placeholders. Target KPIs (60–70% faster verification, 30–40% cost reduction, 90%+ boundary accuracy uplift) are feasibility-analysis targets from the PRD, not live field measurements.

---

## 0:00 – 0:25 | Opening & Region Overview
- **Screen:** Initial load (`1440×900` or `1920×1080`) already shows **238 reconciled parcels** over the local drone orthomosaic. Point out the header **Synthetic data** badge.
- **Say:** "India has digitized 22.3 million cadastral maps, yet cadastral sheets, drone surveys, GNSS points, and municipal tax registers sit in disconnected silos. Geolysis reconciles all four into one trust layer—flagging conflicts without adjudicating ownership."
- **Point out:** Right panel **Region overview** KPIs (~68% Green, ~23% Yellow, ~10% Red), Donut chart, Conflicts by type, and Priority review queue.

## 0:25 – 0:55 | Hero Reconciliation Run (~11 s)
- **Action:** Click **Run reconciliation** (top-right primary button).
- **Screen:** Watch the 7 stages light up in the left rail while the SSE stream drives the map:
  1. Cadastral, drone orthomosaic + vectors, GNSS points, and municipal pins layer in.
  2. Luminous scan sweep runs Geo-processing (EPSG:4326 / EPSG:32643).
  3. Left-to-right GeoAI flash wave matches unlabeled drone polygons by IoU.
  4. Overlap hatches and amber/red deviation vectors appear.
  5. Parcels sweep into Green / Yellow / Red with real measured engine time.
- **Say:** "Every stage runs our deterministic GeoAI pipeline—reprojection, Shapely cleaning, IoU spatial matching, bidirectional Hausdorff deviation, and weighted confidence scoring."

## 0:55 – 1:45 | Guided Tour (Overlap, Deviation, Coverage Gap)
- **Action:** Click **Guided tour** and step through with **Next** (or Right Arrow):
  - **Step 2 (Verified Green parcel):** 4/4 sources agree, IoU > 0.90, score > 0.95.
  - **Step 3 (Boundary deviation, Yellow):** Shows GNSS + drone vs cadastral and the fusion-based recommendation (whether record is stale vs orthomosaic shift).
  - **Step 4 (Overlap conflict, Red):** Zoomed into an encroaching cadastral boundary with red diagonal hatch, Source-overlay mini map, and non-adjudicatory action: *"Prioritise a field re-survey... Both records stay flagged."*
  - **Step 5 (Area mismatch, Red):** Municipal register area vs surveyed area discrepancy.
  - **Step 6 (No drone coverage, Yellow):** North-east hatched gap where single-source geometry cannot be cross-verified.

## 1:45 – 2:20 | Live Engine Tuning & Table Exploration
- **Action:** Exit tour, drag **Geometric weight `w1`** or **Green threshold** in the left rail.
- **Screen:** `Preview` pill illuminates; map, donut, and summary table re-score live (< 100 ms) without polluting the audit trail. Click **Reset to PRD defaults**.
- **Action:** Press `/` to search a parcel ID (e.g. `KH-0142`), then inspect **Conflict log** and **Audit trail** tabs in the bottom dock.

## 2:20 – 3:00 | Close the Loop (3 Sync Batches)
- **Action:** Click **Ingest update 1 of 3** (*Field re-survey batch 1*), then **2 of 3** (*Municipal register update*), then **3 of 3** (*Boundary re-survey batch 2*).
- **Screen:** Expanding green ping rings highlight parcels turning Green; toast reports exact before/after counts (Red drops **23 → 17 → 12 → 6**); resolved conflicts flip to `Resolved` in the Conflict log; Audit trail records every transition.
- **Close:** "Notice 6 Red parcels remain—unresolved encroachments stay transparently flagged for field verification. Intelligence. Validation. Trust."

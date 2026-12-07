"""Unit tests for Geolysis GeoAI engine and deterministic synthetic dataset."""

from __future__ import annotations

import json
import sys
import time
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
ENGINE_DIR = REPO_ROOT / "packages" / "engine"
SEED_DIR = REPO_ROOT / "data" / "seed"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from geolysis_engine import (
    EngineConfig,
    IngestionError,
    load_cadastral,
    load_drone_vectors,
    load_gnss_points,
    load_municipal_records,
    reconcile,
    rescore_parcels,
    validate_drone_geotiff,
)


class TestGeolysisEngine(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.cfg = EngineConfig.from_yaml()
        cls.cad = load_cadastral(cls.cfg, SEED_DIR / "cadastral.geojson")
        cls.dro = load_drone_vectors(cls.cfg, SEED_DIR / "drone_vectors.geojson")
        cls.gnss = load_gnss_points(cls.cfg, SEED_DIR / "gnss_points.csv")
        cls.muni = load_municipal_records(cls.cfg, SEED_DIR / "municipal_records.csv")
        cls.result = reconcile(cls.cad, cls.dro, cls.gnss, cls.muni, cls.cfg)

    def test_parcel_count_and_geotiff(self) -> None:
        self.assertGreaterEqual(len(self.cad), 210)
        self.assertLessEqual(len(self.cad), 270)
        tif_meta = validate_drone_geotiff(SEED_DIR / "drone_orthomosaic.tif")
        self.assertEqual(tif_meta["width"], 1920)
        self.assertEqual(tif_meta["height"], 1240)

    def test_planted_conflict_counts_and_clean_parcels(self) -> None:
        s = self.result.summary
        # Expected planted counts from Section 6
        self.assertEqual(s.overlap_count, 6, "Expected 6 planted overlap pairs (12 parcels)")
        self.assertEqual(s.issue_counts.get("Overlap", 0), 12)
        non_overlap_devs = [
            p for p in self.result.parcels
            if not any(c.kind == "overlap" for c in p.conflicts)
            and any(c.kind == "dev" for c in p.conflicts)
        ]
        self.assertEqual(len(non_overlap_devs), 19, "6 major + 13 minor planted deviations")
        self.assertEqual(s.issue_counts.get("Area mismatch", 0), 16, "5 major + 11 minor area mismatches")
        self.assertEqual(s.issue_counts.get("Owner mismatch", 0), 9)
        self.assertEqual(s.issue_counts.get("Survey no. mismatch", 0), 5)
        self.assertEqual(s.issue_counts.get("Missing municipal record", 0), 3)
        self.assertEqual(s.red_count, 23, "6*2 overlap + 6 major dev + 5 major area = 23 Red")

        # Clean parcels (0 conflicts) must reach Green with score > 0.90
        clean = [p for p in self.result.parcels if not p.conflicts]
        self.assertGreater(len(clean), 140)
        for p in clean:
            self.assertEqual(p.status, "G")
            self.assertGreater(p.confidence_score, 0.90)

        # Total flagged parcels must equal planted (12 + 19 + 16 + 9 + 5 + 3 = 64) + NE drone gap (~12)
        flagged_non_gap = [
            p for p in self.result.parcels
            if p.conflicts and not (len(p.conflicts) == 1 and p.conflicts[0].kind == "nodrone")
        ]
        self.assertEqual(len(flagged_non_gap), 64, "No unplanted parcel outside drone gap may be flagged")

    def test_batch_progression_red_counts(self) -> None:
        bdir = SEED_DIR / "batches"
        # Batch 1: fixes 6 major deviations -> Red 17
        dro1 = load_drone_vectors(self.cfg, bdir / "batch_1_drone_vectors.geojson")
        gnss1 = load_gnss_points(self.cfg, bdir / "batch_1_gnss_points.csv")
        r1 = reconcile(self.cad, dro1, gnss1, self.muni, self.cfg)
        self.assertEqual(r1.summary.red_count, 17)

        # Batch 2: fixes 5 major area + 5 id -> Red 12
        muni2 = load_municipal_records(self.cfg, bdir / "batch_2_municipal_records.csv")
        r2 = reconcile(self.cad, dro1, gnss1, muni2, self.cfg)
        self.assertEqual(r2.summary.red_count, 12)

        # Batch 3: fixes 3 of 6 overlap pairs -> Red 6
        cad3 = load_cadastral(self.cfg, bdir / "batch_3_cadastral.geojson")
        r3 = reconcile(cad3, dro1, gnss1, muni2, self.cfg)
        self.assertEqual(r3.summary.red_count, 6)

    def test_idempotency_nfr3(self) -> None:
        r_again = reconcile(self.cad, self.dro, self.gnss, self.muni, self.cfg)
        self.assertEqual(len(r_again.parcels), len(self.result.parcels))
        for a, b in zip(self.result.parcels, r_again.parcels):
            self.assertEqual(a.parcel_id, b.parcel_id)
            self.assertEqual(a.status, b.status)
            self.assertAlmostEqual(a.confidence_score, b.confidence_score, places=9)
            self.assertEqual(a.primary_issue, b.primary_issue)

    def test_live_rescore_under_100ms(self) -> None:
        alt_cfg = self.cfg.with_overrides({"w1": 0.6, "w2": 0.25, "w3": 0.15, "green": 0.82})
        t0 = time.perf_counter()
        rescored = rescore_parcels(self.result.parcels, alt_cfg)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertEqual(len(rescored), len(self.result.parcels))
        self.assertLess(elapsed_ms, 100.0)

    def test_ingestion_validation_errors(self) -> None:
        with self.assertRaises(IngestionError):
            load_cadastral(self.cfg, raw_bytes=b'{"type": "FeatureCollection", "features": []}', filename="bad.geojson")
        with self.assertRaises(IngestionError):
            load_gnss_points(self.cfg, raw_bytes=b"foo,bar\n1,2\n", filename="bad.csv")
        with self.assertRaises(IngestionError):
            load_municipal_records(self.cfg, raw_bytes=b"parcel_id,owner\nKH-1,A\n", filename="bad.csv")


if __name__ == "__main__":
    unittest.main()

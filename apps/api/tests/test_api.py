"""FastAPI integration tests for Geolysis API."""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
API_DIR = REPO_ROOT / "apps" / "api"
ENGINE_DIR = REPO_ROOT / "packages" / "engine"
for p in (API_DIR, ENGINE_DIR):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from fastapi import HTTPException  # noqa: E402
from geolysis_engine import IngestionError  # noqa: E402
from app import main  # noqa: E402
from app.schemas import ConfigUpdateRequest  # noqa: E402
from app.service import service  # noqa: E402


class TestGeolysisAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        service.startup()

    def test_01_initial_reconciled_state_and_geojson(self) -> None:
        stats = main.get_stats()
        self.assertEqual(stats["total_parcels"], 238)
        self.assertEqual(stats["red_count"], 23)
        self.assertGreater(stats["engine_ms"], 0)

        fc = service.build_geojson_payload()
        self.assertEqual(len(fc["features"]), 238)
        self.assertEqual(len(fc["overlaps"]["features"]), 6)

    def test_02_parcel_detail_and_history(self) -> None:
        d = main.get_parcel("KH-0001")
        self.assertEqual(d["parcel_id"], "KH-0001")
        self.assertIn("geometries", d)
        self.assertIn("metrics", d)

        h = main.get_parcel_history("KH-0001")
        self.assertGreaterEqual(len(h), 1)

    def test_03_preview_score_under_100ms_and_non_persistent(self) -> None:
        before = main.get_stats()
        body = main.preview_score(ConfigUpdateRequest(w1=0.65, w2=0.2, w3=0.15, green=0.80))
        self.assertTrue(body["preview"])
        self.assertLess(body["elapsed_ms"], 100.0)
        after = main.get_stats()
        self.assertEqual(before["red_count"], after["red_count"])
        self.assertEqual(before["green_count"], after["green_count"])

    def test_04_upload_validation_error(self) -> None:
        with self.assertRaises(IngestionError) as ctx:
            service.ingest_source("gnss", "bad.csv", b"col1,col2\n1,2\n")
        self.assertIn("lat", str(ctx.exception).lower())

    def test_05_batches_and_audit(self) -> None:
        for batch_no, expected_red in ((1, 17), (2, 12), (3, 6)):
            res = main.apply_batch(batch_no)
            self.assertEqual(res["after"]["red_count"], expected_red)

        audit = main.get_audit_trail()
        self.assertGreater(len(audit), 3)

        conflicts = main.list_conflicts(resolved=None)
        resolved = [c for c in conflicts if c["resolved"]]
        self.assertGreater(len(resolved), 0)


if __name__ == "__main__":
    unittest.main()

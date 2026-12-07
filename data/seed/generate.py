"""
Deterministic synthetic demo data generator for Geolysis (Section 6).

Generates ~240 parcels in a 960 m x 620 m sample village block near Jaipur district
(EPSG:32643 / UTM Zone 43N), four source files (cadastral.geojson, drone_vectors.geojson,
drone_orthomosaic.tif/.png, gnss_points.csv, municipal_records.csv), and 3 sync batches.

ALL DATA IS SYNTHETIC AND ILLUSTRATIVE.
"""

from __future__ import annotations

import csv
import json
import math
import random
import struct
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw
from pyproj import Transformer

# Allow running standalone without pip install -e
REPO_ROOT = Path(__file__).resolve().parents[2]
ENGINE_DIR = REPO_ROOT / "packages" / "engine"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from geolysis_engine.config import EngineConfig

W = 960.0
H = 620.0

FIRST_NAMES = [
    "Ramesh", "Suresh", "Mahesh", "Kailash", "Mohan", "Bhanwar", "Hanuman", "Gopal",
    "Ramdev", "Shyam", "Prakash", "Dinesh", "Lakhan", "Sunita", "Savitri", "Kamla",
    "Geeta", "Meera", "Laxmi", "Santosh", "Rukmani", "Pushpa", "Bhagwan", "Narayan",
]
MID_NAMES = ["Lal", "Chand", "Singh", "Devi", "Ram", "Kumar", "Das"]
SURNAMES = [
    "Meena", "Gurjar", "Sharma", "Rathore", "Choudhary", "Saini", "Yadav",
    "Bairwa", "Kumawat", "Jat", "Prajapat", "Khandelwal", "Shekhawat", "Verma",
]


def _poly_area(pts: list[tuple[float, float]]) -> float:
    s = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        s += x1 * y2 - x2 * y1
    return abs(s) * 0.5


def _centroid(pts: list[tuple[float, float]]) -> tuple[float, float]:
    a = 0.0
    cx = 0.0
    cy = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        cross = x1 * y2 - x2 * y1
        a += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    a *= 0.5
    return (cx / (6.0 * a), cy / (6.0 * a))


def _lerp(a: tuple[float, float], b: tuple[float, float], t: float) -> tuple[float, float]:
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def _subdivide(quad: list[tuple[float, float]], out: list[list[tuple[float, float]]], rng: random.Random) -> None:
    e0 = math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1])
    e1 = math.hypot(quad[2][0] - quad[1][0], quad[2][1] - quad[1][1])
    target = rng.uniform(1500.0, 2900.0)
    if _poly_area(quad) < target * 1.35 or max(e0, e1) < 36.0:
        out.append(quad)
        return
    qq = [quad[1], quad[2], quad[3], quad[0]] if e0 < e1 else quad
    t = rng.uniform(0.38, 0.62)
    t2 = max(0.30, min(0.70, t + rng.uniform(-0.05, 0.05)))
    a = _lerp(qq[0], qq[1], t)
    b = _lerp(qq[3], qq[2], t2)
    _subdivide([qq[0], a, b, qq[3]], out, rng)
    _subdivide([a, qq[1], qq[2], b], out, rng)


def _warp_point(pt: tuple[float, float]) -> tuple[float, float]:
    x, y = pt
    dx = 0.48 * math.sin(x / 260.0 + 1.3) * math.cos(y / 190.0) + 0.20 * math.sin(y / 120.0)
    dy = 0.42 * math.cos(x / 220.0 + 0.7) * math.sin(y / 170.0 + 2.0) + 0.18 * math.cos(x / 150.0)
    return (x + dx, y + dy)


def _clamp_gauss(rng: random.Random, sigma: float, limit: float) -> float:
    return max(-limit, min(limit, rng.gauss(0.0, sigma)))


def _paint_orthomosaic(
    parcels: list[dict[str, Any]],
    gap: dict[str, float],
    drone_key: str,
    out_png: Path,
    out_tif: Path | None,
    origin_e: float,
    origin_n: float,
) -> None:
    """
    Paint a procedural high-res (1920x1240) rural orthomosaic PNG and georeferenced GeoTIFF.
    """
    scale = 2
    img_w, img_h = int(W * scale), int(H * scale)
    img = Image.new("RGB", (img_w, img_h), (42, 41, 33))
    draw = ImageDraw.Draw(img, "RGBA")
    rng = random.Random(99)

    mg, vl, hl = 26.0, 11.0, 15.0
    bw = (W - 2 * mg - 3 * vl) / 4.0
    bh = (H - 2 * mg - 2 * hl) / 3.0

    # Lanes & roads
    for k in range(1, 4):
        x0 = (mg + k * bw + (k - 1) * vl - 1) * scale
        x1 = (mg + k * bw + k * vl + 1) * scale
        draw.rectangle([x0, 0, x1, img_h], fill=(64, 61, 46, 255))
        cx = (mg + k * bw + (k - 1) * vl + vl / 2) * scale
        draw.line([(cx, 0), (cx, img_h)], fill=(220, 210, 170, 28), width=1)

    for k in range(1, 3):
        y0 = (mg + k * bh + (k - 1) * hl - 1) * scale
        y1 = (mg + k * bh + k * hl + 1) * scale
        draw.rectangle([0, y0, img_w, y1], fill=(64, 61, 46, 255))

    # NE drone coverage gap dark mask
    draw.rectangle(
        [gap["x"] * scale, 0, img_w, (gap["y"] + gap["h"] + 8) * scale],
        fill=(24, 27, 32, 255),
    )

    palette = [
        (58, 74, 43), (70, 87, 47), (91, 102, 54), (110, 106, 60), (122, 106, 71),
        (79, 64, 45), (47, 70, 54), (85, 97, 47), (138, 123, 77), (62, 82, 51),
    ]

    for p in parcels:
        poly = p.get(drone_key)
        if not poly:
            continue
        scaled = [(x * scale, y * scale) for x, y in poly]
        col = palette[rng.randrange(len(palette))]
        draw.polygon(scaled, fill=col + (255,))

        # Crop rows texture clipped conceptually via bounding box lines masked on separate overlay or dense segments
        cc = _centroid(poly)
        ang = rng.uniform(0, math.pi)
        sp = rng.uniform(2.6, 5.2)
        ca, sa = math.cos(ang), math.sin(ang)
        min_x = min(v[0] for v in scaled)
        max_x = max(v[0] for v in scaled)
        min_y = min(v[1] for v in scaled)
        max_y = max(v[1] for v in scaled)
        rad = max(max_x - min_x, max_y - min_y) * 0.55
        row_col = (0, 0, 0, 36) if rng.random() < 0.5 else (255, 245, 200, 22)
        cx, cy = cc[0] * scale, cc[1] * scale
        o = -rad
        while o <= rad:
            lx0, ly0 = cx - rad * ca - o * sa, cy - rad * sa + o * ca
            lx1, ly1 = cx + rad * ca - o * sa, cy + rad * sa + o * ca
            # Draw clipped-ish inside inner 70% around centroid for authentic agricultural furrows
            mx0 = cx + (lx0 - cx) * 0.45
            my0 = cy + (ly0 - cy) * 0.45
            mx1 = cx + (lx1 - cx) * 0.45
            my1 = cy + (ly1 - cy) * 0.45
            draw.line([(mx0, my0), (mx1, my1)], fill=row_col, width=1)
            o += sp

        # Bunds (field embankments)
        draw.polygon(scaled, outline=(14, 12, 8, 165), width=2)
        if rng.random() < 0.18:
            rw, rh = rng.uniform(8, 18), rng.uniform(6, 14)
            draw.rectangle([cx - rw / 2 + 2, cy - rh / 2 + 2, cx + rw / 2 + 2, cy + rh / 2 + 2], fill=(0, 0, 0, 95))
            draw.rectangle([cx - rw / 2, cy - rh / 2, cx + rw / 2, cy + rh / 2], fill=(141, 138, 130, 255))

    # Meandering canal along top horizontal lane
    cy_canal = mg + bh + hl / 2.0
    canal_pts = [((x * scale), (cy_canal + 2.2 * math.sin(x / 55.0)) * scale) for x in range(0, int(W) + 6, 6)]
    draw.line(canal_pts, fill=(38, 65, 75, 255), width=11)
    draw.line(canal_pts, fill=(110, 170, 185, 130), width=3)

    # Trees along lanes
    for _ in range(190):
        if rng.random() < 0.5:
            k = rng.randrange(3)
            x = (mg + (1 + k) * bw + k * vl + rng.uniform(0, vl)) * scale
            y = rng.uniform(0, H) * scale
        else:
            k = rng.randrange(2)
            x = rng.uniform(0, W) * scale
            y = (mg + (1 + k) * bh + k * hl + rng.uniform(0.5, 14.0)) * scale
        rad = rng.uniform(2.5, 5.5)
        draw.ellipse([x - rad, y - rad, x + rad, y + rad], fill=(42, 72, 36, 225))

    # Re-stamp NE gap cleanly so trees/canal edges don't bleed into no-drone zone
    draw.rectangle(
        [gap["x"] * scale, 0, img_w, (gap["y"] + gap["h"] + 8) * scale],
        fill=(24, 27, 32, 255),
    )

    # Subtle film grain
    arr = np.array(img, dtype=np.int16)
    np_rng = np.random.default_rng(99)
    noise = np_rng.integers(-7, 8, size=arr.shape, dtype=np.int16)
    arr = np.clip(arr + noise, 0, 255).astype(np.uint8)
    final_img = Image.fromarray(arr, mode="RGB")

    out_png.parent.mkdir(parents=True, exist_ok=True)
    final_img.save(out_png, format="PNG")

    if out_tif is not None:
        # Write GeoTIFF with standard TIFF GeoKey tags (EPSG:32643) so GDAL/Rasterio/QGIS recognize CRS & bounds
        # Pixel size = 0.5 m (since 1920 px = 960 m, 1240 px = 620 m)
        px_size = 1.0 / scale
        top_n = origin_n + H
        tiff_info = {
            33550: (px_size, px_size, 0.0),              # ModelPixelScaleTag
            33922: (0.0, 0.0, 0.0, origin_e, top_n, 0.0),  # ModelTiepointTag
            34735: (1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32643, 3076, 0, 1, 9001),  # GeoKeyDirectoryTag
        }
        try:
            final_img.save(out_tif, format="TIFF", tiffinfo=tiff_info)
        except Exception:
            final_img.save(out_tif, format="TIFF")


def _to_utm(pt: tuple[float, float], origin_e: float, origin_n: float) -> list[float]:
    # y=0 is North (top_n = origin_n + H), y=H is South (origin_n)
    return [round(origin_e + pt[0], 3), round(origin_n + (H - pt[1]), 3)]


def _write_cadastral_geojson(
    parcels: list[dict[str, Any]],
    cad_key: str,
    out_path: Path,
    origin_e: float,
    origin_n: float,
    to_wgs: Transformer,
) -> None:
    features = []
    for p in parcels:
        ring = [_to_utm(v, origin_e, origin_n) for v in p[cad_key]]
        ring.append(ring[0])
        cc_utm = _to_utm(_centroid(p[cad_key]), origin_e, origin_n)
        lon, lat = to_wgs.transform(cc_utm[0], cc_utm[1])
        ulpin = f"SYN-RJ-{int(abs(lat)*10000)%10000:04d}{int(abs(lon)*10000)%10000:04d}-{p['no']:04d}"
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "parcel_id": p["id"],
                    "block": p["block"],
                    "owner": p["owner"],
                    "ulpin_ready_id": ulpin,
                },
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        )
    fc = {
        "type": "FeatureCollection",
        "name": "cadastral_synthetic_jaipur",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::32643"}},
        "features": features,
    }
    out_path.write_text(json.dumps(fc, indent=2), encoding="utf-8")


def _write_drone_geojson(
    parcels: list[dict[str, Any]],
    drone_key: str,
    out_path: Path,
    origin_e: float,
    origin_n: float,
) -> None:
    features = []
    for idx, p in enumerate(parcels):
        poly = p.get(drone_key)
        if not poly:
            continue
        ring = [_to_utm(v, origin_e, origin_n) for v in poly]
        ring.append(ring[0])
        # Intentionally unlabeled (no parcel_id) per Section 5.1 / FR-10
        features.append(
            {
                "type": "Feature",
                "properties": {"feature_idx": idx, "source": "drone_ortho_vector"},
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        )
    fc = {
        "type": "FeatureCollection",
        "name": "drone_vectors_synthetic_jaipur",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::32643"}},
        "features": features,
    }
    out_path.write_text(json.dumps(fc, indent=2), encoding="utf-8")


def _write_gnss_csv(
    parcels: list[dict[str, Any]],
    gnss_key: str,
    out_path: Path,
    origin_e: float,
    origin_n: float,
    to_wgs: Transformer,
) -> None:
    with out_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["point_id", "parcel_id", "lat", "lon", "elevation_m"])
        pid_counter = 1
        for p in parcels:
            pts = p.get(gnss_key)
            if not pts:
                continue
            for corner_idx, pt in enumerate(pts):
                e, n = _to_utm(pt, origin_e, origin_n)
                lon, lat = to_wgs.transform(e, n)
                writer.writerow(
                    [
                        f"GNSS-{pid_counter:04d}",
                        p["id"],
                        f"{lat:.7f}",
                        f"{lon:.7f}",
                        f"{431.2 + 0.1 * corner_idx:.2f}",
                    ]
                )
                pid_counter += 1


def _write_municipal_csv(
    parcels: list[dict[str, Any]],
    rec_key: str,
    out_path: Path,
    origin_e: float,
    origin_n: float,
    to_wgs: Transformer,
) -> None:
    with out_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["parcel_id", "owner", "area_m2", "address", "lat", "lon"])
        for p in parcels:
            rec = p.get(rec_key)
            if not rec:
                continue
            e, n = _to_utm(rec["pt"], origin_e, origin_n)
            lon, lat = to_wgs.transform(e, n)
            writer.writerow(
                [
                    rec["claimedId"],
                    rec["owner"],
                    rec["area"],
                    rec["address"],
                    f"{lat:.7f}",
                    f"{lon:.7f}",
                ]
            )


def generate_seed_dataset(output_dir: Path | None = None) -> dict[str, Any]:
    """Generate the complete deterministic synthetic dataset and 3 sync batches."""
    cfg = EngineConfig.from_yaml()
    out_dir = output_dir or (REPO_ROOT / "data" / "seed")
    batches_dir = out_dir / "batches"
    out_dir.mkdir(parents=True, exist_ok=True)
    batches_dir.mkdir(parents=True, exist_ok=True)

    to_utm = Transformer.from_crs(cfg.region.crs_storage, cfg.region.crs_metric, always_xy=True)
    to_wgs = Transformer.from_crs(cfg.region.crs_metric, cfg.region.crs_storage, always_xy=True)
    origin_e, origin_n = to_utm.transform(cfg.region.origin_lon, cfg.region.origin_lat)
    # Shift origin_n south by H so top-left (y=0) is near origin_lat and bottom is origin_lat - H
    origin_n = origin_n - H

    rng = random.Random(7421)
    cols, rows = 4, 3
    mg, vl, hl = 26.0, 11.0, 15.0
    bw = (W - 2 * mg - (cols - 1) * vl) / cols
    bh = (H - 2 * mg - (rows - 1) * hl) / rows

    parcels: list[dict[str, Any]] = []
    n = 0
    for r in range(rows):
        for c in range(cols):
            x = mg + c * (bw + vl)
            y = mg + r * (bh + hl)
            j = lambda: rng.uniform(-3.0, 3.0)
            quad = [
                (x + j(), y + j()),
                (x + bw + j(), y + j()),
                (x + bw + j(), y + bh + j()),
                (x + j(), y + bh + j()),
            ]
            sub_polys: list[list[tuple[float, float]]] = []
            _subdivide(quad, sub_polys, rng)
            for poly in sub_polys:
                n += 1
                parcels.append(
                    {
                        "idx": n - 1,
                        "no": n,
                        "id": f"KH-{n:04d}",
                        "block": f"{'ABC'[r]}{c + 1}",
                        "T": [(round(pt[0], 2), round(pt[1], 2)) for pt in poly],
                        "plants": [],
                    }
                )

    gap = {"x": 700.0, "y": 0.0, "w": W - 700.0, "h": 125.0}

    for p in parcels:
        ct = _centroid(p["T"])
        p["cadOrig"] = [_warp_point(v) for v in p["T"]]
        p["cad"] = [v for v in p["cadOrig"]]
        p["inGap"] = ct[0] > gap["x"] and ct[1] < gap["y"] + gap["h"]

        if p["inGap"]:
            p["droneClean"] = None
            p["drone"] = None
        else:
            p["droneClean"] = [
                (v[0] + _clamp_gauss(rng, 0.20, 0.50), v[1] + _clamp_gauss(rng, 0.20, 0.50))
                for v in p["T"]
            ]
            p["drone"] = [v for v in p["droneClean"]]

        if rng.random() < 0.55:
            p["gnssClean"] = [
                (v[0] + _clamp_gauss(rng, 0.12, 0.30), v[1] + _clamp_gauss(rng, 0.12, 0.30))
                for v in p["T"]
            ]
            p["gnss"] = [v for v in p["gnssClean"]]
        else:
            p["gnssClean"] = None
            p["gnss"] = None

        mid = f"{rng.choice(MID_NAMES)} " if rng.random() < 0.55 else ""
        p["owner"] = f"{rng.choice(FIRST_NAMES)} {mid}{rng.choice(SURNAMES)}"

        true_area = _poly_area(p["T"])
        clean_area = round(true_area * (1.0 + _clamp_gauss(rng, 0.008, 0.015)))
        pt = (ct[0] + rng.uniform(-2.5, 2.5), ct[1] + rng.uniform(-2.5, 2.5))
        p["rec"] = {
            "claimedId": p["id"],
            "owner": p["owner"],
            "area": clean_area,
            "address": f"Khasra {p['no']}, Block {p['block']}",
            "pt": pt,
            "fix": {"area": clean_area, "claimedId": p["id"], "owner": p["owner"]},
        }
        p["recFix"] = dict(p["rec"])

    # Build adjacency map from shared vertices
    vmap: dict[tuple[float, float], list[tuple[int, int]]] = {}
    for p in parcels:
        for vi, v in enumerate(p["T"]):
            vmap.setdefault(v, []).append((p["idx"], vi))

    pairs: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for entries in vmap.values():
        for a_idx in range(len(entries)):
            for b_idx in range(a_idx + 1, len(entries)):
                i_p, i_v = entries[a_idx]
                j_p, j_v = entries[b_idx]
                if i_p == j_p:
                    continue
                if i_p < j_p:
                    pairs.setdefault((i_p, j_p), []).append((i_v, j_v))
                else:
                    pairs.setdefault((j_p, i_p), []).append((j_v, i_v))

    def free_parcels() -> list[dict[str, Any]]:
        pool = [p for p in parcels if not p["inGap"] and not p["plants"]]
        rng.shuffle(pool)
        return pool

    # 1. 6 overlap pairs (cadastral edge pushed 3.5 to 6.2 m into neighbour)
    cand_pairs = [
        (key, shared)
        for key, shared in pairs.items()
        if len(shared) >= 2 and not parcels[key[0]]["inGap"] and not parcels[key[1]]["inGap"]
    ]
    rng.shuffle(cand_pairs)
    pk = 0
    for (i, j), shared in cand_pairs:
        if pk >= 6:
            break
        A = parcels[i] if rng.random() < 0.5 else parcels[j]
        B = parcels[j] if A["idx"] == i else parcels[i]
        if A["plants"] or B["plants"]:
            continue
        ia = [s[0] if A["idx"] == i else s[1] for s in shared]
        i0, i1 = ia[0], ia[1]
        # Ensure i0 -> i1 are consecutive vertices on A's ring
        n_verts = len(A["cad"])
        if (i0 + 1) % n_verts != i1 and (i1 + 1) % n_verts != i0:
            continue
        if (i1 + 1) % n_verts == i0:
            i0, i1 = i1, i0
        v1 = A["cad"][i0]
        v2 = A["cad"][i1]
        mid = ((v1[0] + v2[0]) * 0.5, (v1[1] + v2[1]) * 0.5)
        cb = _centroid(B["T"])
        nx, ny = -(v2[1] - v1[1]), (v2[0] - v1[0])
        nl = math.hypot(nx, ny)
        nx /= nl
        ny /= nl
        if nx * (cb[0] - mid[0]) + ny * (cb[1] - mid[1]) < 0:
            nx, ny = -nx, -ny
        sh = rng.uniform(3.8, 5.5)
        # Keep corners v1, v2 pinned so adjacent 3rd parcels never get collateral overlaps;
        # push an interior encroachment tab (15%..85% of the shared edge) into parcel B.
        p_a = _lerp(v1, v2, 0.12)
        p_b = _lerp(v1, v2, 0.88)
        tab_a = (round(p_a[0] + nx * sh, 2), round(p_a[1] + ny * sh, 2))
        tab_b = (round(p_b[0] + nx * sh, 2), round(p_b[1] + ny * sh, 2))
        A["cad"] = A["cad"][: i0 + 1] + [tab_a, tab_b] + A["cad"][i0 + 1 :]
        A["plants"].append({"type": "overlap", "pair": pk, "role": "encroacher"})
        B["plants"].append({"type": "overlap", "pair": pk, "role": "encroached"})
        pk += 1

    # 2. 6 major boundary deviations (6.2 to 9.0 m) & 13 minor boundary deviations (2.8 to 4.2 m)
    def plant_dev(p: dict[str, Any], mag: float, size: str) -> None:
        ang = rng.uniform(0.0, 2.0 * math.pi)
        vx, vy = math.cos(ang) * mag, math.sin(ang) * mag
        p["drone"] = [(v[0] + vx, v[1] + vy) for v in p["droneClean"]]
        if p["gnss"] and rng.random() < 0.5:
            p["gnss"] = [(v[0] + vx, v[1] + vy) for v in p["gnssClean"]]
        p["plants"].append({"type": "dev", "size": size})

    for p in free_parcels()[:6]:
        plant_dev(p, rng.uniform(6.2, 9.0), "major")
    for p in free_parcels()[:13]:
        plant_dev(p, rng.uniform(2.8, 4.2), "minor")

    # 3. 5 major area mismatches (20 to 34%) & 11 minor area mismatches (7 to 12%)
    for p in free_parcels()[:5]:
        sign = -1.0 if rng.random() < 0.5 else 1.0
        p["rec"]["area"] = round(p["rec"]["area"] * (1.0 + sign * rng.uniform(0.20, 0.34)))
        p["plants"].append({"type": "area", "size": "major"})
    for p in free_parcels()[:11]:
        sign = -1.0 if rng.random() < 0.5 else 1.0
        p["rec"]["area"] = round(p["rec"]["area"] * (1.0 + sign * rng.uniform(0.075, 0.12)))
        p["plants"].append({"type": "area", "size": "minor"})

    # 4. 9 owner mismatches
    for p in free_parcels()[:9]:
        toks = p["owner"].split()
        f = rng.choice([x for x in FIRST_NAMES if x != toks[0]])
        m = f"{rng.choice([x for x in MID_NAMES if x != toks[1]])} " if len(toks) == 3 else ""
        p["rec"]["owner"] = f"{f} {m}{toks[-1]}"
        p["plants"].append({"type": "owner"})

    # 5. 5 survey-number mismatches
    for p in free_parcels()[:5]:
        p["rec"]["claimedId"] = f"KH-{p['no']:04d}/{rng.randint(1, 3)}"
        p["plants"].append({"type": "id"})

    # 6. 3 missing municipal records
    for p in free_parcels()[:3]:
        p["rec"] = None
        p["plants"].append({"type": "missing"})

    # Write baseline 4 source files
    _write_cadastral_geojson(parcels, "cad", out_dir / "cadastral.geojson", origin_e, origin_n, to_wgs)
    _write_drone_geojson(parcels, "drone", out_dir / "drone_vectors.geojson", origin_e, origin_n)
    _write_gnss_csv(parcels, "gnss", out_dir / "gnss_points.csv", origin_e, origin_n, to_wgs)
    _write_municipal_csv(parcels, "rec", out_dir / "municipal_records.csv", origin_e, origin_n, to_wgs)
    _paint_orthomosaic(
        parcels,
        gap,
        "drone",
        out_dir / "drone_orthomosaic.png",
        out_dir / "drone_orthomosaic.tif",
        origin_e,
        origin_n,
    )

    # Create 3 sync batch states cumulatively
    # Batch 1: Field re-survey batch 1 -> fixes the 6 major deviations
    b1_touched = []
    for p in parcels:
        if any(pl["type"] == "dev" and pl["size"] == "major" for pl in p["plants"]):
            p["drone"] = [v for v in p["droneClean"]]
            if p["gnssClean"] is not None:
                p["gnss"] = [v for v in p["gnssClean"]]
            b1_touched.append(p["id"])
    _write_drone_geojson(parcels, "drone", batches_dir / "batch_1_drone_vectors.geojson", origin_e, origin_n)
    _write_gnss_csv(parcels, "gnss", batches_dir / "batch_1_gnss_points.csv", origin_e, origin_n, to_wgs)
    _paint_orthomosaic(
        parcels,
        gap,
        "drone",
        batches_dir / "batch_1_orthomosaic.png",
        None,
        origin_e,
        origin_n,
    )

    # Batch 2: Municipal register update -> fixes 5 major area mismatches & 5 survey-number mismatches
    b2_touched = []
    for p in parcels:
        if p["rec"] and any(
            (pl["type"] == "area" and pl["size"] == "major") or pl["type"] == "id" for pl in p["plants"]
        ):
            p["rec"]["area"] = p["rec"]["fix"]["area"]
            p["rec"]["claimedId"] = p["rec"]["fix"]["claimedId"]
            b2_touched.append(p["id"])
    _write_municipal_csv(parcels, "rec", batches_dir / "batch_2_municipal_records.csv", origin_e, origin_n, to_wgs)

    # Batch 3: Boundary re-survey batch 2 -> fixes 3 of the 6 overlap pairs (pairs 0, 1, 2)
    b3_touched = []
    for p in parcels:
        if any(pl["type"] == "overlap" and pl["pair"] < 3 for pl in p["plants"]):
            p["cad"] = [v for v in p["cadOrig"]]
            b3_touched.append(p["id"])
    _write_cadastral_geojson(parcels, "cad", batches_dir / "batch_3_cadastral.geojson", origin_e, origin_n, to_wgs)

    # Bounds metadata in WGS84 for MapLibre image source
    sw_lon, sw_lat = to_wgs.transform(origin_e, origin_n)
    ne_lon, ne_lat = to_wgs.transform(origin_e + W, origin_n + H)
    gap_sw_lon, gap_sw_lat = to_wgs.transform(origin_e + gap["x"], origin_n + (H - gap["h"]))
    gap_ne_lon, gap_ne_lat = to_wgs.transform(origin_e + W, origin_n + H)

    meta = {
        "region": cfg.region.name,
        "crs_metric": cfg.region.crs_metric,
        "crs_storage": cfg.region.crs_storage,
        "total_parcels": len(parcels),
        "origin_easting": origin_e,
        "origin_northing": origin_n,
        "bounds_wgs84": {
            "sw": [sw_lon, sw_lat],
            "ne": [ne_lon, ne_lat],
            "nw": [sw_lon, ne_lat],
            "se": [ne_lon, sw_lat],
        },
        "gap_polygon_wgs84": [
            [gap_sw_lon, gap_sw_lat],
            [gap_ne_lon, gap_sw_lat],
            [gap_ne_lon, gap_ne_lat],
            [gap_sw_lon, gap_ne_lat],
            [gap_sw_lon, gap_sw_lat],
        ],
        "batches": [
            {
                "batch_no": 1,
                "name": "Field re-survey batch 1",
                "description": "Orthomosaic re-georeferenced with GNSS control",
                "touched_parcels": b1_touched,
            },
            {
                "batch_no": 2,
                "name": "Municipal register update",
                "description": "Area and survey number corrections",
                "touched_parcels": b2_touched,
            },
            {
                "batch_no": 3,
                "name": "Boundary re-survey batch 2",
                "description": "Three encroachments corrected on the cadastral sheet",
                "touched_parcels": b3_touched,
            },
        ],
    }
    (out_dir / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


if __name__ == "__main__":
    info = generate_seed_dataset()
    print(f"Generated {info['total_parcels']} synthetic parcels in {REPO_ROOT / 'data' / 'seed'}")

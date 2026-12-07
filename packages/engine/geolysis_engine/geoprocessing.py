"""CRS normalization, Shapely geometry cleaning, and schema standardization (FR-6..FR-8)."""

from __future__ import annotations

from functools import lru_cache
from typing import Iterable

from pyproj import Transformer
from shapely.geometry import GeometryCollection, MultiPolygon, Point, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import orient, transform
from shapely.validation import make_valid


@lru_cache(maxsize=16)
def get_transformer(src_crs: str, dst_crs: str) -> Transformer:
    """Cached pyproj Transformer with always_xy=True (lon/lat or easting/northing)."""
    return Transformer.from_crs(src_crs, dst_crs, always_xy=True)


def reproject_geom(geom: BaseGeometry, src_crs: str, dst_crs: str) -> BaseGeometry:
    """Reproject any Shapely geometry from src_crs to dst_crs."""
    if src_crs.upper() == dst_crs.upper():
        return geom
    transformer = get_transformer(src_crs, dst_crs)
    return transform(transformer.transform, geom)


def clean_polygon(geom: BaseGeometry, min_area_m2: float = 1.0) -> Polygon | None:
    """
    Validate and clean a polygon geometry (FR-7):
    - Fix self-intersections with make_valid
    - Extract dominant Polygon from MultiPolygon / GeometryCollection (removing slivers)
    - Orient exterior CCW and close gaps
    """
    if geom is None or geom.is_empty:
        return None
    fixed = geom if geom.is_valid else make_valid(geom)
    if fixed.is_empty:
        return None

    poly: Polygon | None = None
    if isinstance(fixed, Polygon):
        poly = fixed
    elif isinstance(fixed, (MultiPolygon, GeometryCollection)):
        candidates = [g for g in fixed.geoms if isinstance(g, Polygon) and not g.is_empty]
        if not candidates:
            # Check nested collections
            for g in fixed.geoms:
                if isinstance(g, MultiPolygon):
                    candidates.extend(sub for sub in g.geoms if not sub.is_empty)
        if candidates:
            poly = max(candidates, key=lambda g: g.area)

    if poly is None or poly.is_empty or poly.area < min_area_m2:
        return None

    # Snap tiny slivers / buffer(0) cleanup and enforce standard CCW exterior
    if not poly.is_valid:
        poly = poly.buffer(0)
        if not isinstance(poly, Polygon) or poly.is_empty:
            return None

    return orient(poly, sign=1.0)


def normalize_parcel_id(raw_id: str | None) -> str:
    if not raw_id:
        return ""
    return str(raw_id).strip().upper()


def normalize_owner_name(raw_name: str | None) -> str:
    if not raw_name:
        return ""
    return " ".join(str(raw_name).strip().split())


def densify_ring(coords: Iterable[tuple[float, float]], step_m: float = 3.0) -> list[tuple[float, float]]:
    """Densify exterior polygon ring edges at most every `step_m` meters."""
    pts = list(coords)
    if len(pts) < 2:
        return pts
    out: list[tuple[float, float]] = []
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        dx = x1 - x0
        dy = y1 - y0
        dist = (dx * dx + dy * dy) ** 0.5
        n = max(1, int(-(-dist // step_m)))  # ceil(dist / step_m)
        for k in range(n):
            t = k / n
            out.append((x0 + dx * t, y0 + dy * t))
    return out


def make_ulpin_ready_id(parcel_id: str, centroid_wgs84: Point) -> str:
    """
    Generate an illustrative ULPIN-mappable (Bhu-Aadhaar 14-char style) synthetic identifier
    for future interoperability (NFR-6). Clearly synthetic (prefix SYN-).
    """
    lat_code = f"{int(abs(centroid_wgs84.y) * 10000) % 10000:04d}"
    lon_code = f"{int(abs(centroid_wgs84.x) * 10000) % 10000:04d}"
    num = "".join(ch for ch in parcel_id if ch.isdigit()).zfill(4)[-4:]
    return f"SYN-RJ-{lat_code}{lon_code}-{num}"

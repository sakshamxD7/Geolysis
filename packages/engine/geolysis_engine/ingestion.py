"""Multi-source ingestion & schema validation (FR-1..FR-5)."""

from __future__ import annotations

import csv
import io
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import geopandas as gpd
from shapely.geometry import Point, Polygon, shape

from .config import EngineConfig
from .geoprocessing import (
    clean_polygon,
    make_ulpin_ready_id,
    normalize_owner_name,
    normalize_parcel_id,
    reproject_geom,
)
from .models import CadastralRecord, DroneFeature, GnssPoint, MunicipalRecord


class IngestionError(ValueError):
    """Raised when uploaded or loaded geospatial/tabular data fails FR-5 validation."""


def _detect_geojson_crs(payload: dict[str, Any], default_crs: str) -> str:
    crs_obj = payload.get("crs")
    if isinstance(crs_obj, dict):
        props = crs_obj.get("properties") or {}
        name = str(props.get("name", ""))
        if "32643" in name:
            return "EPSG:32643"
        if "4326" in name or "CRS84" in name:
            return "EPSG:4326"
    # Heuristic check on first coordinate pair if CRS omitted
    features = payload.get("features") or []
    if features:
        geom = features[0].get("geometry") or {}
        coords = geom.get("coordinates")
        while isinstance(coords, list) and coords and isinstance(coords[0], list):
            coords = coords[0]
        if isinstance(coords, (list, tuple)) and len(coords) >= 2:
            x, y = float(coords[0]), float(coords[1])
            if abs(x) <= 180 and abs(y) <= 90:
                return "EPSG:4326"
            return "EPSG:32643"
    return default_crs


def _parse_kml_features(raw_bytes: bytes) -> list[dict[str, Any]]:
    """Lightweight KML Placemark Polygon parser so KML works without fiona/libkml."""
    try:
        root = ET.fromstring(raw_bytes)
    except ET.ParseError as exc:
        raise IngestionError(f"Malformed KML XML: {exc}") from exc

    features: list[dict[str, Any]] = []
    for pm in root.iter():
        if not pm.tag.endswith("Placemark"):
            continue
        props: dict[str, Any] = {}
        coords_text: str | None = None
        for child in pm.iter():
            tag = child.tag.split("}")[-1]
            if tag == "name" and child.text:
                props["parcel_id"] = child.text.strip()
            elif tag == "SimpleData" and child.attrib.get("name"):
                props[child.attrib["name"]] = (child.text or "").strip()
            elif tag == "coordinates" and child.text:
                coords_text = child.text.strip()
        if not coords_text:
            continue
        ring: list[list[float]] = []
        for token in coords_text.split():
            parts = token.split(",")
            if len(parts) >= 2:
                ring.append([float(parts[0]), float(parts[1])])
        if len(ring) >= 3:
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": {"type": "Polygon", "coordinates": [ring]},
                }
            )
    if not features:
        raise IngestionError("KML contains no valid Polygon Placemark features.")
    return features


def _load_vector_features(
    file_path: Path | str | None = None,
    raw_bytes: bytes | None = None,
    filename: str = "",
    default_crs: str = "EPSG:32643",
) -> tuple[list[dict[str, Any]], str]:
    path_obj = Path(file_path) if file_path is not None else None
    suffix = (Path(filename).suffix or (path_obj.suffix if path_obj else "")).lower()
    if raw_bytes is None and path_obj is not None:
        raw_bytes = path_obj.read_bytes()

    if suffix in (".geojson", ".json", "") and raw_bytes is not None:
        try:
            payload = json.loads(raw_bytes.decode("utf-8"))
        except Exception as exc:
            raise IngestionError(f"Invalid GeoJSON file: {exc}") from exc
        if payload.get("type") != "FeatureCollection" or not isinstance(payload.get("features"), list):
            raise IngestionError("GeoJSON must be a FeatureCollection with a 'features' list.")
        if not payload["features"]:
            raise IngestionError("GeoJSON FeatureCollection contains zero features.")
        return payload["features"], _detect_geojson_crs(payload, default_crs)

    if suffix == ".kml" and raw_bytes is not None:
        return _parse_kml_features(raw_bytes), "EPSG:4326"

    if suffix in (".shp", ".zip", ".gpkg") and file_path is not None:
        try:
            gdf = gpd.read_file(file_path)
        except Exception as exc:
            raise IngestionError(f"Failed to read vector dataset '{file_path.name}': {exc}") from exc
        if gdf.empty:
            raise IngestionError(f"Vector dataset '{file_path.name}' contains zero features.")
        src_crs = gdf.crs.to_string() if gdf.crs else default_crs
        feats = json.loads(gdf.to_json())["features"]
        return feats, src_crs

    raise IngestionError(f"Unsupported vector format '{suffix}'. Expected GeoJSON, Shapefile (.shp/.zip), or KML.")


def load_cadastral(
    cfg: EngineConfig,
    file_path: Path | None = None,
    raw_bytes: bytes | None = None,
    filename: str = "cadastral.geojson",
) -> list[CadastralRecord]:
    """Load and validate cadastral parcel polygons (FR-1, FR-5..FR-8)."""
    features, src_crs = _load_vector_features(
        file_path=file_path,
        raw_bytes=raw_bytes,
        filename=filename,
        default_crs=cfg.region.crs_metric,
    )
    records: list[CadastralRecord] = []
    seen_ids: set[str] = set()

    for idx, feat in enumerate(features):
        geom_raw = feat.get("geometry")
        if not geom_raw:
            raise IngestionError(f"Cadastral feature #{idx + 1} is missing geometry.")
        try:
            shp = shape(geom_raw)
        except Exception as exc:
            raise IngestionError(f"Cadastral feature #{idx + 1} has invalid geometry: {exc}") from exc

        if shp.geom_type not in ("Polygon", "MultiPolygon"):
            raise IngestionError(
                f"Cadastral feature #{idx + 1} has geometry type '{shp.geom_type}'; expected Polygon or MultiPolygon."
            )

        props = feat.get("properties") or {}
        pid = normalize_parcel_id(
            props.get("parcel_id") or props.get("khasra_no") or props.get("id") or props.get("PARCEL_ID")
        )
        if not pid:
            raise IngestionError(f"Cadastral feature #{idx + 1} is missing required 'parcel_id' attribute.")
        if pid in seen_ids:
            raise IngestionError(f"Duplicate cadastral parcel_id '{pid}' detected.")
        seen_ids.add(pid)

        metric_poly = clean_polygon(reproject_geom(shp, src_crs, cfg.region.crs_metric))
        if metric_poly is None:
            raise IngestionError(f"Cadastral parcel '{pid}' collapsed or has area < 1 m² after cleaning.")

        wgs84_poly = clean_polygon(
            reproject_geom(metric_poly, cfg.region.crs_metric, cfg.region.crs_storage),
            min_area_m2=1e-12,
        )
        assert isinstance(wgs84_poly, Polygon)

        block = str(props.get("block") or "A1").strip()
        owner = normalize_owner_name(props.get("owner") or props.get("owner_name") or "Unknown")
        ulpin = str(props.get("ulpin_ready_id") or make_ulpin_ready_id(pid, wgs84_poly.centroid))

        records.append(
            CadastralRecord(
                parcel_id=pid,
                block=block,
                owner=owner,
                geometry_metric=metric_poly,
                geometry_wgs84=wgs84_poly,
                ulpin_ready_id=ulpin,
                raw_attributes=dict(props),
            )
        )

    return records


def load_drone_vectors(
    cfg: EngineConfig,
    file_path: Path | None = None,
    raw_bytes: bytes | None = None,
    filename: str = "drone_vectors.geojson",
) -> list[DroneFeature]:
    """Load and validate drone-derived boundary polygons (FR-2, FR-5..FR-8)."""
    features, src_crs = _load_vector_features(
        file_path=file_path,
        raw_bytes=raw_bytes,
        filename=filename,
        default_crs=cfg.region.crs_metric,
    )
    out: list[DroneFeature] = []
    for idx, feat in enumerate(features):
        geom_raw = feat.get("geometry")
        if not geom_raw:
            raise IngestionError(f"Drone feature #{idx + 1} is missing geometry.")
        try:
            shp = shape(geom_raw)
        except Exception as exc:
            raise IngestionError(f"Drone feature #{idx + 1} has invalid geometry: {exc}") from exc
        if shp.geom_type not in ("Polygon", "MultiPolygon"):
            raise IngestionError(f"Drone feature #{idx + 1} must be Polygon/MultiPolygon, got '{shp.geom_type}'.")

        metric_poly = clean_polygon(reproject_geom(shp, src_crs, cfg.region.crs_metric))
        if metric_poly is None:
            continue
        wgs84_poly = clean_polygon(
            reproject_geom(metric_poly, cfg.region.crs_metric, cfg.region.crs_storage),
            min_area_m2=1e-12,
        )
        assert isinstance(wgs84_poly, Polygon)
        out.append(
            DroneFeature(
                feature_idx=idx,
                geometry_metric=metric_poly,
                geometry_wgs84=wgs84_poly,
                raw_attributes=dict(feat.get("properties") or {}),
            )
        )
    if not out:
        raise IngestionError("Drone dataset produced zero valid polygons after geometry cleaning.")
    return out


def validate_drone_geotiff(file_path: Path | str) -> dict[str, Any]:
    """Validate GeoTIFF orthomosaic metadata (FR-2, FR-5) using rasterio or TIFF fallback."""
    file_path = Path(file_path)
    if not file_path.exists():
        raise IngestionError(f"GeoTIFF file not found: {file_path}")
    try:
        import rasterio  # type: ignore

        with rasterio.open(file_path) as src:
            if src.width <= 0 or src.height <= 0:
                raise IngestionError("GeoTIFF has invalid dimensions.")
            return {
                "width": src.width,
                "height": src.height,
                "count": src.count,
                "crs": str(src.crs),
                "bounds": list(src.bounds),
            }
    except ImportError:
        from PIL import Image

        with Image.open(file_path) as img:
            w, h = img.size
            if w <= 0 or h <= 0:
                raise IngestionError("TIFF raster has invalid dimensions.")
            return {"width": w, "height": h, "count": len(img.getbands()), "crs": "EPSG:32643"}
    except Exception as exc:
        raise IngestionError(f"Invalid GeoTIFF orthomosaic '{file_path.name}': {exc}") from exc


def load_gnss_points(
    cfg: EngineConfig,
    file_path: Path | str | None = None,
    raw_bytes: bytes | None = None,
    filename: str = "gnss_points.csv",
) -> list[GnssPoint]:
    """Load and validate GNSS survey points from CSV or GeoJSON (FR-3, FR-5..FR-8)."""
    path_obj = Path(file_path) if file_path is not None else None
    suffix = (Path(filename).suffix or (path_obj.suffix if path_obj else "")).lower()
    if raw_bytes is None and path_obj is not None:
        raw_bytes = path_obj.read_bytes()
    if raw_bytes is None:
        raise IngestionError("No GNSS data provided.")

    if suffix in (".geojson", ".json"):
        features, src_crs = _load_vector_features(raw_bytes=raw_bytes, filename=filename, default_crs="EPSG:4326")
        points: list[GnssPoint] = []
        for idx, feat in enumerate(features):
            shp = shape(feat["geometry"])
            if shp.geom_type != "Point":
                raise IngestionError(f"GNSS GeoJSON feature #{idx + 1} must be Point, got '{shp.geom_type}'.")
            pt_wgs = reproject_geom(shp, src_crs, cfg.region.crs_storage)
            pt_met = reproject_geom(pt_wgs, cfg.region.crs_storage, cfg.region.crs_metric)
            props = feat.get("properties") or {}
            points.append(
                GnssPoint(
                    point_id=str(props.get("point_id") or f"GNSS-{idx + 1}"),
                    parcel_hint=normalize_parcel_id(props.get("parcel_id")) or None,
                    point_metric=Point(pt_met.x, pt_met.y),
                    point_wgs84=Point(pt_wgs.x, pt_wgs.y),
                    elevation_m=float(props.get("elevation_m") or 431.0),
                )
            )
        return points

    if suffix != ".csv":
        raise IngestionError(f"Unsupported GNSS format '{suffix}'. Expected .csv or .geojson.")

    text = raw_bytes.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise IngestionError("GNSS CSV is empty or missing header row.")
    cols = {c.strip().lower() for c in reader.fieldnames}
    has_latlon = {"lat", "lon"}.issubset(cols) or {"latitude", "longitude"}.issubset(cols)
    has_xy = {"easting", "northing"}.issubset(cols)
    if not (has_latlon or has_xy):
        raise IngestionError("GNSS CSV must include 'lat'/'lon' (or 'latitude'/'longitude') or 'easting'/'northing'.")

    points = []
    for idx, row in enumerate(reader, start=1):
        norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
        try:
            if has_latlon:
                lat = float(norm.get("lat") or norm["latitude"])
                lon = float(norm.get("lon") or norm["longitude"])
                if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                    raise IngestionError(f"GNSS row {idx}: coordinates ({lat}, {lon}) out of WGS84 bounds.")
                pt_wgs = Point(lon, lat)
                pt_met = reproject_geom(pt_wgs, cfg.region.crs_storage, cfg.region.crs_metric)
            else:
                easting = float(norm["easting"])
                northing = float(norm["northing"])
                pt_met = Point(easting, northing)
                pt_wgs = reproject_geom(pt_met, cfg.region.crs_metric, cfg.region.crs_storage)
            elev = float(norm.get("elevation_m") or norm.get("elevation") or 431.0)
        except IngestionError:
            raise
        except Exception as exc:
            raise IngestionError(f"GNSS CSV row {idx} has non-numeric coordinate or elevation: {exc}") from exc

        points.append(
            GnssPoint(
                point_id=norm.get("point_id") or f"GNSS-{idx}",
                parcel_hint=normalize_parcel_id(norm.get("parcel_id")) or None,
                point_metric=Point(pt_met.x, pt_met.y),
                point_wgs84=Point(pt_wgs.x, pt_wgs.y),
                elevation_m=elev,
            )
        )

    if not points:
        raise IngestionError("GNSS CSV contains zero point rows.")
    return points


def load_municipal_records(
    cfg: EngineConfig,
    file_path: Path | str | None = None,
    raw_bytes: bytes | None = None,
    filename: str = "municipal_records.csv",
) -> list[MunicipalRecord]:
    """Load and validate municipal property tax/assessment records (FR-4, FR-5..FR-8)."""
    path_obj = Path(file_path) if file_path is not None else None
    suffix = (Path(filename).suffix or (path_obj.suffix if path_obj else "")).lower()
    if raw_bytes is None and path_obj is not None:
        raw_bytes = path_obj.read_bytes()
    if raw_bytes is None:
        raise IngestionError("No municipal data provided.")

    if suffix in (".geojson", ".json"):
        features, src_crs = _load_vector_features(raw_bytes=raw_bytes, filename=filename, default_crs="EPSG:4326")
        out: list[MunicipalRecord] = []
        for idx, feat in enumerate(features, start=1):
            props = feat.get("properties") or {}
            shp = shape(feat["geometry"])
            pt = shp.centroid if shp.geom_type != "Point" else shp
            pt_wgs = reproject_geom(pt, src_crs, cfg.region.crs_storage)
            pt_met = reproject_geom(pt_wgs, cfg.region.crs_storage, cfg.region.crs_metric)
            claimed_id = normalize_parcel_id(props.get("parcel_id") or props.get("survey_no"))
            if not claimed_id:
                raise IngestionError(f"Municipal feature #{idx} missing 'parcel_id'.")
            area_val = float(props.get("area_m2") or props.get("area") or 0)
            if area_val <= 0:
                raise IngestionError(f"Municipal feature #{idx} ('{claimed_id}') has invalid area '{area_val}'.")
            out.append(
                MunicipalRecord(
                    claimed_id=claimed_id,
                    owner=normalize_owner_name(props.get("owner") or props.get("owner_name") or ""),
                    area_m2=area_val,
                    address=str(props.get("address") or ""),
                    point_metric=Point(pt_met.x, pt_met.y),
                    point_wgs84=Point(pt_wgs.x, pt_wgs.y),
                    raw_attributes=dict(props),
                )
            )
        return out

    if suffix != ".csv":
        raise IngestionError(f"Unsupported municipal format '{suffix}'. Expected .csv or .geojson.")

    text = raw_bytes.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise IngestionError("Municipal CSV is empty or missing header row.")
    cols = {c.strip().lower() for c in reader.fieldnames}
    required = {"parcel_id", "owner", "area_m2"}
    missing = required - cols
    if missing:
        raise IngestionError(f"Municipal CSV missing required columns: {', '.join(sorted(missing))}.")
    if not ({"lat", "lon"}.issubset(cols) or {"easting", "northing"}.issubset(cols)):
        raise IngestionError("Municipal CSV must include location pin columns ('lat'/'lon' or 'easting'/'northing').")

    records: list[MunicipalRecord] = []
    for idx, row in enumerate(reader, start=1):
        norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
        claimed_id = normalize_parcel_id(norm.get("parcel_id"))
        if not claimed_id:
            raise IngestionError(f"Municipal CSV row {idx}: empty 'parcel_id'.")
        try:
            area_m2 = float(norm["area_m2"])
            if area_m2 <= 0:
                raise IngestionError(f"Municipal CSV row {idx} ('{claimed_id}'): area_m2 must be > 0.")
            if "lat" in norm and "lon" in norm and norm["lat"] and norm["lon"]:
                lat, lon = float(norm["lat"]), float(norm["lon"])
                pt_wgs = Point(lon, lat)
                pt_met = reproject_geom(pt_wgs, cfg.region.crs_storage, cfg.region.crs_metric)
            else:
                pt_met = Point(float(norm["easting"]), float(norm["northing"]))
                pt_wgs = reproject_geom(pt_met, cfg.region.crs_metric, cfg.region.crs_storage)
        except IngestionError:
            raise
        except Exception as exc:
            raise IngestionError(f"Municipal CSV row {idx} ('{claimed_id}') parse error: {exc}") from exc

        records.append(
            MunicipalRecord(
                claimed_id=claimed_id,
                owner=normalize_owner_name(norm.get("owner") or ""),
                area_m2=area_m2,
                address=norm.get("address") or "",
                point_metric=Point(pt_met.x, pt_met.y),
                point_wgs84=Point(pt_wgs.x, pt_wgs.y),
                raw_attributes=dict(norm),
            )
        )

    if not records:
        raise IngestionError("Municipal CSV contains zero records.")
    return records

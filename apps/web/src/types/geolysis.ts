export type StatusCode = 'G' | 'Y' | 'R';
export type StatusLabel = 'Green' | 'Yellow' | 'Red';
export type ColorMode = 'status' | 'score' | 'dev';
export type DockTab = 'table' | 'conf' | 'audit';
export type StatusFilter = 'all' | StatusCode;

export interface ConflictItem {
  kind: string;
  conflict_type: string;
  label: string;
  severity: 'major' | 'minor';
  penalty: number;
  detail: string;
  other_parcel_id?: string | null;
}

export interface ParcelMetrics {
  area_cadastral_m2: number;
  perim_cadastral_m: number;
  area_drone_m2: number | null;
  perim_drone_m: number | null;
  area_harmonized_m2: number;
  perim_harmonized_m: number;
  area_municipal_m2: number | null;
  iou: number | null;
  hausdorff_m: number | null;
  centroid_offset_m: number | null;
  gnss_fit_m: number | null;
  gnss_drone_fit_m: number | null;
  area_diff_pct: number | null;
  owner_similarity: number | null;
  id_mismatch: string | null;
}

export interface ScoreParts {
  geometric: number;
  attribute: number;
  source: number;
  w1: number;
  w2: number;
  w3: number;
  penalty: number;
  source_count: number;
}

export interface GeoPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface GeoPoint {
  type: 'Point';
  coordinates: number[];
}

export interface ParcelOverlap {
  other_parcel_id: string;
  area_m2: number;
  geometry: GeoPolygon;
}

export interface ParcelProperties {
  parcel_id: string;
  ulpin_ready_id: string;
  block: string;
  owner: string;
  area_m2: number;
  perimeter_m: number;
  confidence_score: number;
  status: StatusLabel;
  status_code: StatusCode;
  primary_issue: string | null;
  recommended_action: string;
  sources: string[];
  metrics: ParcelMetrics;
  parts: ScoreParts;
  conflicts: ConflictItem[];
  municipal_owner: string | null;
  municipal_claimed_id: string | null;
  municipal_address: string | null;
  cadastral_geom: GeoPolygon;
  drone_geom: GeoPolygon | null;
  gnss_points: GeoPoint[];
  municipal_pin: GeoPoint | null;
  overlaps: ParcelOverlap[];
  centroid: [number, number];
}

export interface ParcelFeature {
  type: 'Feature';
  id: string;
  properties: ParcelProperties;
  geometry: GeoPolygon;
}

export interface RegionSummary {
  total_parcels: number;
  green_count: number;
  yellow_count: number;
  red_count: number;
  mean_confidence: number;
  issue_counts: Record<string, number>;
  total_conflicts: number;
  overlap_count: number;
  cadastral_count: number;
  drone_count: number;
  gnss_count: number;
  municipal_count: number;
  drone_matched_count: number;
  municipal_by_id_count: number;
  municipal_by_geo_count: number;
  valid_geometries_count: number;
  engine_ms: number;
  run_number: number;
  batch_applied: number;
  ortho_variant: string;
}

export interface ParcelsGeoJSONResponse {
  type: 'FeatureCollection';
  metadata: {
    region: string;
    crs_metric: string;
    crs_storage: string;
    total_parcels: number;
    bounds_wgs84: {
      sw: [number, number];
      ne: [number, number];
      nw: [number, number];
      se: [number, number];
    };
    gap_polygon_wgs84: number[][];
    batches: Array<{
      batch_no: number;
      name: string;
      description: string;
      touched_parcels: string[];
    }>;
    run_number: number;
    batch_applied: number;
    ortho_variant: string;
    summary: RegionSummary;
  };
  features: ParcelFeature[];
  overlaps: {
    type: 'FeatureCollection';
    features: Array<{
      type: 'Feature';
      properties: { parcel_a: string; parcel_b: string; area_m2: number };
      geometry: GeoPolygon;
    }>;
  };
  deviations: {
    type: 'FeatureCollection';
    features: Array<{
      type: 'Feature';
      properties: { parcel_id: string; distance_m: number; severity: 'major' | 'minor' };
      geometry: { type: 'LineString'; coordinates: number[][] };
    }>;
  };
}

export interface TuningConfig {
  w1: number;
  w2: number;
  w3: number;
  green: number;
  red: number;
  deviation_minor_m: number;
  area_minor_pct: number;
  deviation_major_m: number;
  area_major_pct: number;
  overlap_tol_m2: number;
}

export interface ConflictLogRow {
  id: number | string;
  parcel_id: string;
  conflict_type: string;
  kind: string;
  label: string;
  severity: 'major' | 'minor';
  details: { detail: string; penalty?: number; other?: string | null };
  detected_at: string;
  resolved: boolean;
  resolved_at: string | null;
  resolved_by: string | null;
}

export interface AuditEntry {
  id: number | string;
  recorded_at: string;
  actor: string;
  parcel_id: string | null;
  from_status: StatusCode | null;
  to_status: StatusCode | null;
  summary: string | null;
  trigger: string;
}

export interface ParcelHistoryRow {
  id: number | string;
  parcel_id: string;
  confidence_score: number;
  status: StatusLabel;
  status_code: StatusCode;
  primary_issue: string | null;
  trigger: string;
  recorded_at: string;
}

export interface LayerVisibility {
  ortho: boolean;
  parcels: boolean;
  conf: boolean;
  cad: boolean;
  dro: boolean;
  gnss: boolean;
  mun: boolean;
}

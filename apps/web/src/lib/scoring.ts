/**
 * Exact TypeScript port of packages/engine/geolysis_engine/scoring.py + conflicts.py.
 * Powers Offline Demo Mode live tuning & batch re-scoring with parity to the Python engine.
 */

import type {
  ConflictItem,
  ParcelFeature,
  ParcelsGeoJSONResponse,
  ParcelMetrics,
  ScoreParts,
  StatusCode,
  StatusLabel,
  TuningConfig,
} from '../types/geolysis';

export const DEFAULT_TUNING: TuningConfig = {
  w1: 0.5,
  w2: 0.3,
  w3: 0.2,
  green: 0.85,
  red: 0.5,
  deviation_minor_m: 2.0,
  area_minor_pct: 5.0,
  deviation_major_m: 5.0,
  area_major_pct: 15.0,
  overlap_tol_m2: 3.0,
};

const PENALTIES = {
  overlap: 0.3,
  dev_major: 0.25,
  dev_minor: 0.12,
  area_major: 0.22,
  area_minor: 0.08,
  id_mismatch: 0.12,
  owner_mismatch: 0.08,
  missing_municipal: 0.08,
  no_drone: 0.06,
};

const STATUS_LABELS: Record<StatusCode, StatusLabel> = {
  G: 'Green',
  Y: 'Yellow',
  R: 'Red',
};

const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));

function recommendedAction(
  conflicts: ConflictItem[],
  metrics: ParcelMetrics,
  claimedId: string | null,
  cfg: TuningConfig
): string {
  if (!conflicts.length) {
    return 'No action needed. Boundaries and attributes agree across all sources.';
  }
  const primary = conflicts[0];
  if (primary.kind === 'overlap') {
    const other = primary.other_parcel_id || 'the neighbouring parcel';
    return `Prioritise a field re-survey of the shared boundary with ${other}. Both records stay flagged until a surveyed line is recorded.`;
  }
  if (primary.kind === 'dev') {
    const gc = metrics.gnss_fit_m;
    const gd = metrics.gnss_drone_fit_m;
    if (gc != null && gd != null) {
      if (gd < cfg.deviation_minor_m + 0.6 && gc > cfg.deviation_minor_m) {
        return 'Drone and GNSS agree against the cadastral sheet, so the record is likely stale. Propose a cadastral update.';
      }
      if (gc < gd) {
        return 'GNSS supports the cadastral boundary. Check orthomosaic georeferencing before changing the record.';
      }
    }
    return 'Two geometry sources disagree. Schedule a GNSS check of corner points.';
  }
  if (primary.kind === 'area') {
    return 'Municipal area differs from the surveyed area. Verify on site, then update the property record.';
  }
  if (primary.kind === 'owner') {
    return 'Owner name differs between the cadastral and municipal records. Check against the mutation register.';
  }
  if (primary.kind === 'id') {
    return `The municipal record cites ${claimedId || 'a sub-division number'}, which does not match this parcel. Reconcile the sub-division entry.`;
  }
  if (primary.kind === 'missing') {
    return 'No municipal property record was found for this parcel. Confirm assessment status with the local body.';
  }
  if (primary.kind === 'nodrone') {
    return 'Schedule a drone flight for this area. Geometry is currently single-source.';
  }
  return 'Review flagged discrepancies and schedule field verification.';
}

export function rescoreParcelFeature(
  feat: ParcelFeature,
  cfg: TuningConfig
): {
  confidence_score: number;
  status_code: StatusCode;
  status: StatusLabel;
  parts: ScoreParts;
  conflicts: ConflictItem[];
  primary_issue: string | null;
  recommended_action: string;
} {
  const p = feat.properties;
  const m = p.metrics;
  const ws = cfg.w1 + cfg.w2 + cfg.w3 || 1;
  const w1 = cfg.w1 / ws;
  const w2 = cfg.w2 / ws;
  const w3 = cfg.w3 / ws;

  const hasDrone = p.drone_geom != null;
  const hasGnss = p.gnss_points.length > 0;
  const hasMuni = p.municipal_claimed_id != null || p.municipal_owner != null;

  const gs = m.gnss_fit_m != null ? clamp(1 - (m.gnss_fit_m - 0.5) / 4.5) : null;
  let g: number;
  if (m.iou != null) {
    g = clamp((m.iou - 0.45) / 0.4);
    if (gs != null) g = 0.65 * g + 0.35 * gs;
  } else {
    g = gs != null ? 0.45 + 0.35 * gs : 0.45;
  }

  let a = 0.5;
  if (hasMuni && m.area_diff_pct != null && m.owner_similarity != null) {
    const areaScore = clamp(1 - (m.area_diff_pct - 2) / 23);
    const ownerScore = m.owner_similarity >= 0.5 ? 1 : 0.3;
    const idScore = m.id_mismatch ? 0.4 : 1;
    a = 0.55 * areaScore + 0.25 * ownerScore + 0.2 * idScore;
  }

  const sourceCount = 1 + (hasDrone ? 1 : 0) + (hasGnss ? 1 : 0) + (hasMuni ? 1 : 0);
  const s = sourceCount / 4;

  const conflicts: ConflictItem[] = [];

  for (const ov of p.overlaps) {
    if (ov.area_m2 > cfg.overlap_tol_m2) {
      conflicts.push({
        kind: 'overlap',
        conflict_type: 'overlap',
        label: 'Overlap',
        severity: 'major',
        penalty: PENALTIES.overlap,
        other_parcel_id: ov.other_parcel_id,
        detail: `Overlaps ${ov.other_parcel_id} by ${Math.round(ov.area_m2)} m²`,
      });
    }
  }

  if (m.hausdorff_m != null) {
    if (m.hausdorff_m > cfg.deviation_major_m) {
      conflicts.push({
        kind: 'dev',
        conflict_type: 'boundary_deviation',
        label: 'Boundary deviation',
        severity: 'major',
        penalty: PENALTIES.dev_major,
        detail: `Cadastral and drone boundaries differ by ${m.hausdorff_m.toFixed(1)} m`,
      });
    } else if (m.hausdorff_m > cfg.deviation_minor_m) {
      conflicts.push({
        kind: 'dev',
        conflict_type: 'boundary_deviation',
        label: 'Boundary deviation',
        severity: 'minor',
        penalty: PENALTIES.dev_minor,
        detail: `Cadastral and drone boundaries differ by ${m.hausdorff_m.toFixed(1)} m`,
      });
    }
  }

  if (m.area_diff_pct != null && m.area_municipal_m2 != null) {
    const amFmt = Math.round(m.area_municipal_m2).toLocaleString('en-IN');
    const ahFmt = Math.round(m.area_harmonized_m2).toLocaleString('en-IN');
    const detail = `Municipal area ${amFmt} m² vs surveyed ${ahFmt} m² (${m.area_diff_pct.toFixed(1)}%)`;
    if (m.area_diff_pct > cfg.area_major_pct) {
      conflicts.push({
        kind: 'area',
        conflict_type: 'attribute_mismatch',
        label: 'Area mismatch',
        severity: 'major',
        penalty: PENALTIES.area_major,
        detail,
      });
    } else if (m.area_diff_pct > cfg.area_minor_pct) {
      conflicts.push({
        kind: 'area',
        conflict_type: 'attribute_mismatch',
        label: 'Area mismatch',
        severity: 'minor',
        penalty: PENALTIES.area_minor,
        detail,
      });
    }
  }

  if (hasMuni && m.owner_similarity != null && m.owner_similarity < 0.5) {
    conflicts.push({
      kind: 'owner',
      conflict_type: 'attribute_mismatch',
      label: 'Owner mismatch',
      severity: 'minor',
      penalty: PENALTIES.owner_mismatch,
      detail: `Cadastral "${p.owner}" vs municipal "${p.municipal_owner ?? ''}"`,
    });
  }

  if (m.id_mismatch) {
    conflicts.push({
      kind: 'id',
      conflict_type: 'attribute_mismatch',
      label: 'Survey no. mismatch',
      severity: 'minor',
      penalty: PENALTIES.id_mismatch,
      detail: `Municipal record cites ${m.id_mismatch}, joined by location`,
    });
  }

  if (!hasMuni) {
    conflicts.push({
      kind: 'missing',
      conflict_type: 'attribute_mismatch',
      label: 'Missing municipal record',
      severity: 'minor',
      penalty: PENALTIES.missing_municipal,
      detail: 'No municipal record joined to this parcel',
    });
  }

  if (!hasDrone) {
    conflicts.push({
      kind: 'nodrone',
      conflict_type: 'source_gap',
      label: 'No drone coverage',
      severity: 'minor',
      penalty: PENALTIES.no_drone,
      detail: 'Outside drone flight area; geometry is single-source',
    });
  }

  conflicts.sort((x, y) => {
    const sDiff = (x.severity === 'major' ? 0 : 1) - (y.severity === 'major' ? 0 : 1);
    if (sDiff !== 0) return sDiff;
    if (y.penalty !== x.penalty) return y.penalty - x.penalty;
    return x.kind.localeCompare(y.kind);
  });

  const pen = conflicts.reduce((acc, c) => acc + c.penalty, 0);
  const score = clamp(w1 * g + w2 * a + w3 * s - pen);
  const hasMajor = conflicts.some((c) => c.severity === 'major');
  const status_code: StatusCode =
    hasMajor || score < cfg.red ? 'R' : score >= cfg.green && conflicts.length === 0 ? 'G' : 'Y';

  return {
    confidence_score: Number(score.toFixed(4)),
    status_code,
    status: STATUS_LABELS[status_code],
    parts: {
      geometric: Number(g.toFixed(4)),
      attribute: Number(a.toFixed(4)),
      source: Number(s.toFixed(4)),
      w1: Number(w1.toFixed(4)),
      w2: Number(w2.toFixed(4)),
      w3: Number(w3.toFixed(4)),
      penalty: Number(pen.toFixed(4)),
      source_count: sourceCount,
    },
    conflicts,
    primary_issue: conflicts.length ? conflicts[0].label : null,
    recommended_action: recommendedAction(conflicts, m, p.municipal_claimed_id, cfg),
  };
}

export function rescoreGeoJSONLocal(
  fc: ParcelsGeoJSONResponse,
  cfg: TuningConfig
): ParcelsGeoJSONResponse {
  let green = 0;
  let yellow = 0;
  let red = 0;
  let sumScore = 0;
  let totalConflicts = 0;
  const issueCounts: Record<string, number> = {};

  const updatedFeatures = fc.features.map((feat) => {
    const res = rescoreParcelFeature(feat, cfg);
    if (res.status_code === 'G') green++;
    else if (res.status_code === 'Y') yellow++;
    else red++;
    sumScore += res.confidence_score;
    for (const c of res.conflicts) {
      issueCounts[c.label] = (issueCounts[c.label] || 0) + 1;
      totalConflicts++;
    }
    return {
      ...feat,
      properties: {
        ...feat.properties,
        ...res,
      },
    };
  });

  return {
    ...fc,
    metadata: {
      ...fc.metadata,
      summary: {
        ...fc.metadata.summary,
        green_count: green,
        yellow_count: yellow,
        red_count: red,
        mean_confidence: Number((sumScore / Math.max(1, updatedFeatures.length)).toFixed(4)),
        issue_counts: issueCounts,
        total_conflicts: totalConflicts,
      },
    },
    features: updatedFeatures,
  };
}

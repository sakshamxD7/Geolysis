import type {
  AuditEntry,
  ConflictLogRow,
  ParcelHistoryRow,
  ParcelsGeoJSONResponse,
  TuningConfig,
} from '../types/geolysis';

export interface DemoBatchesFile {
  batches: Array<{
    batch_no: number;
    name: string;
    description: string;
    ortho_variant: string;
    geojson: ParcelsGeoJSONResponse;
  }>;
}

const API_BASE = '/api/v1';

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 10000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadInitialWorkspace(): Promise<{
  demoMode: boolean;
  geojson: ParcelsGeoJSONResponse;
  conflicts: ConflictLogRow[];
  audit: AuditEntry[];
  batchesFile: DemoBatchesFile | null;
}> {
  try {
    const [geojson, conflicts, audit] = await Promise.all([
      fetchJson<ParcelsGeoJSONResponse>(`${API_BASE}/parcels.geojson`, undefined, 3000),
      fetchJson<ConflictLogRow[]>(`${API_BASE}/conflicts`, undefined, 3000),
      fetchJson<AuditEntry[]>(`${API_BASE}/audit`, undefined, 3000),
    ]);
    return { demoMode: false, geojson, conflicts, audit, batchesFile: null };
  } catch {
    // Automatic Offline Demo Mode fallback (Section 9)
    const [geojson, batchesFile] = await Promise.all([
      fetchJson<ParcelsGeoJSONResponse>('/demo/parcels.geojson'),
      fetchJson<DemoBatchesFile>('/demo/batches.json'),
    ]);
    const nowIso = new Date().toISOString();
    const conflicts: ConflictLogRow[] = [];
    for (const f of geojson.features) {
      for (const c of f.properties.conflicts) {
        conflicts.push({
          id: `${f.properties.parcel_id}-${c.kind}-${c.other_parcel_id ?? ''}`,
          parcel_id: f.properties.parcel_id,
          conflict_type: c.conflict_type,
          kind: c.kind,
          label: c.label,
          severity: c.severity,
          details: { detail: c.detail, penalty: c.penalty, other: c.other_parcel_id ?? null },
          detected_at: nowIso,
          resolved: false,
          resolved_at: null,
          resolved_by: null,
        });
      }
    }
    const s = geojson.metadata.summary;
    const audit: AuditEntry[] = [
      {
        id: 'demo-run-1',
        recorded_at: nowIso,
        actor: 'system (demo)',
        parcel_id: null,
        from_status: null,
        to_status: null,
        summary: `Pipeline run #1: ${s.total_parcels} parcels classified (${s.green_count} Green, ${s.yellow_count} Yellow, ${s.red_count} Red)`,
        trigger: 'Initial pipeline run (Offline Demo Mode)',
      },
    ];
    return { demoMode: true, geojson, conflicts, audit, batchesFile };
  }
}

export async function fetchParcelHistoryApi(parcelId: string): Promise<ParcelHistoryRow[]> {
  return fetchJson<ParcelHistoryRow[]>(`${API_BASE}/parcels/${encodeURIComponent(parcelId)}/history`);
}

export async function previewScoreApi(cfg: TuningConfig): Promise<{
  elapsed_ms: number;
  summary: {
    total_parcels: number;
    green_count: number;
    yellow_count: number;
    red_count: number;
    mean_confidence: number;
    issue_counts: Record<string, number>;
    total_conflicts: number;
  };
  parcels: Array<{
    parcel_id: string;
    confidence_score: number;
    status: 'Green' | 'Yellow' | 'Red';
    status_code: 'G' | 'Y' | 'R';
    primary_issue: string | null;
    recommended_action: string;
    parts: ParcelFeatureScoreParts;
    conflicts: ParcelsGeoJSONResponse['features'][number]['properties']['conflicts'];
  }>;
}> {
  return fetchJson(`${API_BASE}/preview-score`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      w1: cfg.w1,
      w2: cfg.w2,
      w3: cfg.w3,
      green: cfg.green,
      red: cfg.red,
      deviation_minor_m: cfg.deviation_minor_m,
      area_minor_pct: cfg.area_minor_pct,
    }),
  });
}

type ParcelFeatureScoreParts = ParcelsGeoJSONResponse['features'][number]['properties']['parts'];

export async function applyBatchApi(batchNo: number): Promise<{
  batch_no: number;
  trigger: string;
  before: ParcelsGeoJSONResponse['metadata']['summary'];
  after: ParcelsGeoJSONResponse['metadata']['summary'];
  changed_parcels: string[];
  improved_to_green: string[];
  geojson: ParcelsGeoJSONResponse;
}> {
  return fetchJson(`${API_BASE}/batches/${batchNo}/apply`, { method: 'POST' });
}

export async function fetchConflictsApi(): Promise<ConflictLogRow[]> {
  return fetchJson<ConflictLogRow[]>(`${API_BASE}/conflicts`);
}

export async function fetchAuditApi(): Promise<AuditEntry[]> {
  return fetchJson<AuditEntry[]>(`${API_BASE}/audit`);
}

export async function queueParcelApi(parcelId: string): Promise<{ parcel_id: string; queued: boolean }> {
  return fetchJson(`${API_BASE}/parcels/${encodeURIComponent(parcelId)}/queue`, { method: 'POST' });
}

export function getOrthomosaicUrl(variant: string, demoMode: boolean): string {
  return demoMode ? `/demo/${variant}` : `/api/v1/orthomosaic/${variant}`;
}

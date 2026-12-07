import { create } from 'zustand';
import {
  applyBatchApi,
  fetchAuditApi,
  fetchConflictsApi,
  fetchParcelHistoryApi,
  loadInitialWorkspace,
  previewScoreApi,
  queueParcelApi,
  type DemoBatchesFile,
} from '../lib/api';
import { DEFAULT_TUNING, rescoreGeoJSONLocal } from '../lib/scoring';
import type {
  AuditEntry,
  ColorMode,
  ConflictLogRow,
  DockTab,
  LayerVisibility,
  ParcelFeature,
  ParcelHistoryRow,
  ParcelsGeoJSONResponse,
  RegionSummary,
  StatusCode,
  StatusFilter,
  TuningConfig,
} from '../types/geolysis';

export type StageState = 'idle' | 'run' | 'done';

export interface ConsoleLine {
  id: number;
  tag: string;
  msg: string;
  tone?: 'ok' | 'normal';
}

export interface ToastItem {
  id: number;
  text: string;
}

export interface TourStep {
  title: string;
  body: string;
  parcelId: string | null;
  isLast?: boolean;
}

export const PIPELINE_STAGES = [
  { title: 'Ingestion', defaultDesc: 'Cadastral, drone, GNSS, municipal' },
  { title: 'Geo-processing', defaultDesc: 'CRS normalisation, geometry checks' },
  { title: 'Spatial database', defaultDesc: 'parcel, source_record, conflict_log' },
  { title: 'GeoAI engine', defaultDesc: 'IoU matching, boundary metrics' },
  { title: 'Conflict engine', defaultDesc: 'Overlap, deviation, attributes' },
  { title: 'Confidence engine', defaultDesc: 'Weighted score, Green/Yellow/Red' },
  { title: 'WebGIS', defaultDesc: 'Map, insights, sync loop' },
];

const SEV_ORDER: Record<StatusCode, number> = { R: 0, Y: 1, G: 2 };

interface GeolysisState {
  loading: boolean;
  demoMode: boolean;
  geojson: ParcelsGeoJSONResponse | null;
  baseGeojson: ParcelsGeoJSONResponse | null; // un-previewed baseline for current batch
  demoBatches: DemoBatchesFile | null;
  summary: RegionSummary | null;
  conflictsLog: ConflictLogRow[];
  auditLog: AuditEntry[];
  parcelHistories: Record<string, ParcelHistoryRow[]>;
  queuedIds: Record<string, boolean>;

  selectedId: string | null;
  flyRequestSeq: number;
  fitRequestSeq: number;
  colorMode: ColorMode;
  layers: LayerVisibility;
  dockTab: DockTab;
  statusFilter: StatusFilter;
  dockCollapsed: boolean;

  tuning: TuningConfig;
  previewDirty: boolean;

  pipelineRunning: boolean;
  neutralMask: boolean;
  flashWaveSeq: number;
  colorWaveSeq: number;
  scanSweepSeq: number;
  pingIds: string[];
  stageStates: StageState[];
  stageDetails: string[];
  bannerText: string;
  bannerProgress: number;
  consoleVisible: boolean;
  consoleLogs: ConsoleLine[];
  runNumber: number;
  batchNo: number;
  syncPulse: boolean;

  tourActive: boolean;
  tourStepIdx: number;
  tourSteps: TourStep[];
  toasts: ToastItem[];

  init: () => Promise<void>;
  selectParcel: (parcelId: string | null, opts?: { fly?: boolean }) => Promise<void>;
  setColorMode: (mode: ColorMode) => void;
  toggleLayer: (key: keyof LayerVisibility, on?: boolean) => void;
  setDockTab: (tab: DockTab) => void;
  setStatusFilter: (f: StatusFilter) => void;
  toggleDock: () => void;
  requestFit: () => void;
  updateTuning: (patch: Partial<TuningConfig>) => Promise<void>;
  resetTuning: () => Promise<void>;
  runReconciliation: () => Promise<void>;
  applyNextBatch: () => Promise<void>;
  queueParcel: (parcelId: string) => Promise<void>;
  addToast: (text: string) => void;
  startTour: () => void;
  stepTour: (delta: number) => void;
  endTour: () => void;
}

let toastSeq = 1;
let logSeq = 1;

const sleep = (ms: number) => {
  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return new Promise<void>((resolve) => setTimeout(resolve, reduced ? 0 : ms));
};

function computeStageDetails(s: RegionSummary): string[] {
  return [
    `4 source types · ${(s.cadastral_count + s.drone_count + s.gnss_count + s.municipal_count).toLocaleString('en-IN')} records`,
    `${s.valid_geometries_count.toLocaleString('en-IN')} geometries validated`,
    `${(s.cadastral_count + s.drone_count + s.gnss_count + s.municipal_count).toLocaleString('en-IN')} source rows staged`,
    `${s.drone_matched_count}/${s.drone_count} drone polygons matched`,
    `${s.total_conflicts.toLocaleString('en-IN')} conflicts flagged`,
    `Mean score ${s.mean_confidence.toFixed(2)}`,
    `Live · ${Math.round(s.engine_ms)} ms engine time`,
  ];
}

function buildTourStepsFromGeojson(fc: ParcelsGeoJSONResponse): TourStep[] {
  const features = fc.features;
  const byScoreDesc = (fn: (f: ParcelFeature) => boolean) =>
    features.filter(fn).sort((a, b) => b.properties.confidence_score - a.properties.confidence_score);

  const ok =
    byScoreDesc((f) => f.properties.status_code === 'G' && f.properties.sources.length === 4)[0] ||
    byScoreDesc((f) => f.properties.status_code === 'G')[0];

  const dv =
    features
      .filter(
        (f) =>
          f.properties.status_code === 'Y' &&
          f.properties.conflicts[0]?.kind === 'dev' &&
          f.properties.gnss_points.length > 0
      )
      .sort((a, b) => (b.properties.metrics.hausdorff_m ?? 0) - (a.properties.metrics.hausdorff_m ?? 0))[0] ||
    features.find((f) => f.properties.status_code === 'Y' && f.properties.conflicts[0]?.kind === 'dev');

  const ov = features
    .filter((f) => f.properties.conflicts.some((c) => c.kind === 'overlap') && f.properties.overlaps.length > 0)
    .sort((a, b) => (b.properties.overlaps[0]?.area_m2 ?? 0) - (a.properties.overlaps[0]?.area_m2 ?? 0))[0];

  const ar = features.find(
    (f) => f.properties.conflicts[0]?.kind === 'area' && f.properties.conflicts[0]?.severity === 'major'
  );
  const gp = features.find((f) => f.properties.conflicts[0]?.kind === 'nodrone');

  const steps: TourStep[] = [
    {
      title: 'One region, four sources',
      body: 'Cadastral records, drone boundaries, GNSS points and municipal files are reconciled into one parcel layer. Every parcel carries a confidence score and a status colour.',
      parcelId: null,
    },
  ];

  if (ok) {
    const p = ok.properties;
    steps.push({
      title: `${p.parcel_id} is verified`,
      body: `All four sources agree. Cadastral and drone boundaries overlap with IoU ${(p.metrics.iou ?? 0).toFixed(2)}, municipal area is within ${(p.metrics.area_diff_pct ?? 0).toFixed(1)}% of surveyed area, and the score is ${p.confidence_score.toFixed(2)}.`,
      parcelId: p.parcel_id,
    });
  }

  if (dv) {
    const p = dv.properties;
    steps.push({
      title: `${p.parcel_id}: boundary deviation`,
      body: `The drone boundary sits ${(p.metrics.hausdorff_m ?? 0).toFixed(1)} m from the cadastral line. ${p.recommended_action} Score ${p.confidence_score.toFixed(2)}, status ${p.status.toLowerCase()}.`,
      parcelId: p.parcel_id,
    });
  }

  if (ov) {
    const p = ov.properties;
    const cov = p.conflicts.find((c) => c.kind === 'overlap');
    const ovInfo = p.overlaps.find((o) => o.other_parcel_id === cov?.other_parcel_id) || p.overlaps[0];
    steps.push({
      title: `${p.parcel_id} overlaps ${cov?.other_parcel_id ?? 'neighbour'}`,
      body: `The cadastral polygon encroaches ${Math.round(ovInfo?.area_m2 ?? 0)} m² into the neighbouring parcel. Both records turn Red and enter the priority queue. The system flags conflicts; it never decides ownership.`,
      parcelId: p.parcel_id,
    });
  }

  if (ar) {
    const p = ar.properties;
    steps.push({
      title: `${p.parcel_id}: area mismatch`,
      body: `${p.conflicts[0].detail}. A discrepancy this large is flagged as a major conflict regardless of the overall score.`,
      parcelId: p.parcel_id,
    });
  }

  if (gp) {
    const p = gp.properties;
    steps.push({
      title: `${p.parcel_id}: no drone coverage`,
      body: 'This parcel sits outside the drone flight footprint. With single-source geometry the engine cannot cross-verify the boundary, so it stays Yellow until covered.',
      parcelId: p.parcel_id,
    });
  }

  steps.push({
    title: 'Close the loop',
    body: 'Ingest a field re-survey update to re-match and re-score the region. Red parcels turn Green where sources now agree, and every change is logged to the audit trail.',
    parcelId: null,
    isLast: true,
  });

  return steps;
}

export const useGeolysisStore = create<GeolysisState>((set, get) => ({
  loading: true,
  demoMode: false,
  geojson: null,
  baseGeojson: null,
  demoBatches: null,
  summary: null,
  conflictsLog: [],
  auditLog: [],
  parcelHistories: {},
  queuedIds: {},

  selectedId: null,
  flyRequestSeq: 0,
  fitRequestSeq: 0,
  colorMode: 'status',
  layers: {
    ortho: true,
    parcels: true,
    conf: true,
    cad: false,
    dro: false,
    gnss: false,
    mun: false,
  },
  dockTab: 'table',
  statusFilter: 'all',
  dockCollapsed: false,

  tuning: { ...DEFAULT_TUNING },
  previewDirty: false,

  pipelineRunning: false,
  neutralMask: false,
  flashWaveSeq: 0,
  colorWaveSeq: 0,
  scanSweepSeq: 0,
  pingIds: [],
  stageStates: PIPELINE_STAGES.map(() => 'done'),
  stageDetails: PIPELINE_STAGES.map((s) => s.defaultDesc),
  bannerText: 'Initialising Geolysis engine…',
  bannerProgress: 0,
  consoleVisible: false,
  consoleLogs: [],
  runNumber: 1,
  batchNo: 0,
  syncPulse: false,

  tourActive: false,
  tourStepIdx: 0,
  tourSteps: [],
  toasts: [],

  addToast: (text: string) => {
    const id = toastSeq++;
    set((st) => ({ toasts: [...st.toasts, { id, text }] }));
    setTimeout(() => {
      set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) }));
    }, 3500);
  },

  init: async () => {
    const { demoMode, geojson, conflicts, audit, batchesFile } = await loadInitialWorkspace();
    const s = geojson.metadata.summary;
    set({
      loading: false,
      demoMode,
      geojson,
      baseGeojson: geojson,
      demoBatches: batchesFile,
      summary: s,
      conflictsLog: conflicts,
      auditLog: audit,
      runNumber: s.run_number || 1,
      batchNo: s.batch_applied || 0,
      stageStates: PIPELINE_STAGES.map(() => 'done'),
      stageDetails: computeStageDetails(s),
      bannerText: `Reconciled · ${s.total_parcels} parcels · ${Math.round(s.engine_ms)} ms`,
      fitRequestSeq: 1,
    });
  },

  selectParcel: async (parcelId, opts) => {
    const fly = Boolean(opts?.fly);
    set((st) => ({
      selectedId: parcelId,
      flyRequestSeq: parcelId && fly ? st.flyRequestSeq + 1 : st.flyRequestSeq,
    }));
    if (parcelId && !get().demoMode && !get().parcelHistories[parcelId]) {
      try {
        const hist = await fetchParcelHistoryApi(parcelId);
        set((st) => ({
          parcelHistories: { ...st.parcelHistories, [parcelId]: hist },
        }));
      } catch {
        // Ignore history fetch errors in preview/offline transition
      }
    }
  },

  setColorMode: (mode) => set({ colorMode: mode }),

  toggleLayer: (key, on) =>
    set((st) => ({
      layers: { ...st.layers, [key]: on !== undefined ? on : !st.layers[key] },
    })),

  setDockTab: (dockTab) => set({ dockTab }),
  setStatusFilter: (statusFilter) => set({ statusFilter }),
  toggleDock: () => set((st) => ({ dockCollapsed: !st.dockCollapsed })),
  requestFit: () => set((st) => ({ fitRequestSeq: st.fitRequestSeq + 1 })),

  updateTuning: async (patch) => {
    const base = get().baseGeojson;
    if (!base) return;
    const nextCfg = { ...get().tuning, ...patch };
    const dirty = (Object.keys(DEFAULT_TUNING) as (keyof TuningConfig)[]).some(
      (k) => Math.abs(nextCfg[k] - DEFAULT_TUNING[k]) > 1e-6
    );

    if (!get().demoMode) {
      try {
        const preview = await previewScoreApi(nextCfg);
        const byId = new Map(preview.parcels.map((p) => [p.parcel_id, p]));
        const nextGeo: ParcelsGeoJSONResponse = {
          ...base,
          metadata: {
            ...base.metadata,
            summary: {
              ...base.metadata.summary,
              ...preview.summary,
            },
          },
          features: base.features.map((f) => {
            const upd = byId.get(f.properties.parcel_id);
            return upd ? { ...f, properties: { ...f.properties, ...upd } } : f;
          }),
        };
        set({
          tuning: nextCfg,
          previewDirty: dirty,
          geojson: nextGeo,
          summary: nextGeo.metadata.summary,
        });
        return;
      } catch {
        // Fallback to instant client-side preview
      }
    }

    const localRescored = rescoreGeoJSONLocal(base, nextCfg);
    set({
      tuning: nextCfg,
      previewDirty: dirty,
      geojson: localRescored,
      summary: localRescored.metadata.summary,
    });
  },

  resetTuning: async () => {
    await get().updateTuning({ ...DEFAULT_TUNING });
  },

  runReconciliation: async () => {
    if (get().pipelineRunning) return;
    const base = get().baseGeojson;
    if (!base) return;

    set({
      pipelineRunning: true,
      selectedId: null,
      colorMode: 'status',
      neutralMask: true,
      bannerProgress: 5,
      bannerText: 'Stage 1 of 7 · Ingestion',
      stageStates: PIPELINE_STAGES.map((_, i) => (i === 0 ? 'run' : 'idle')),
      stageDetails: PIPELINE_STAGES.map((s) => s.defaultDesc),
      consoleVisible: true,
      consoleLogs: [],
      layers: {
        ortho: false,
        parcels: true,
        conf: false,
        cad: false,
        dro: false,
        gnss: false,
        mun: false,
      },
    });
    get().requestFit();

    const pushLog = (tag: string, msg: string, tone?: 'ok' | 'normal') => {
      set((st) => ({
        consoleLogs: [...st.consoleLogs, { id: logSeq++, tag, msg, tone }].slice(-7),
      }));
    };

    const s = base.metadata.summary;
    const details = computeStageDetails(s);

    // If online, drive the 7 stages directly from backend SSE /api/v1/runs/stream
    if (!get().demoMode && typeof EventSource !== 'undefined') {
      const sseCompleted = await new Promise<boolean>((resolve) => {
        const es = new EventSource('/api/v1/runs/stream');
        let finished = false;
        const cleanup = (ok: boolean) => {
          if (finished) return;
          finished = true;
          es.close();
          resolve(ok);
        };

        es.addEventListener('stage', (ev: MessageEvent) => {
          const payload = JSON.parse(ev.data) as {
            stage: number;
            name: string;
            engine_stage_ms: number;
            logs: Array<[string, string, string | null]>;
          };
          const idx = payload.stage;
          set((st) => ({
            bannerText: `Stage ${idx + 1} of 7 · ${payload.name}`,
            bannerProgress: ((idx + 1) / 7) * 100,
            stageStates: st.stageStates.map((_, i) => (i < idx ? 'done' : i === idx ? 'run' : 'idle')),
            stageDetails: st.stageDetails.map((d, i) => (i > 0 && i === idx - 1 ? details[idx - 1] : d)),
            scanSweepSeq: idx === 1 ? st.scanSweepSeq + 1 : st.scanSweepSeq,
            flashWaveSeq: idx === 3 ? st.flashWaveSeq + 1 : st.flashWaveSeq,
            neutralMask: idx < 5,
            colorWaveSeq: idx === 5 ? st.colorWaveSeq + 1 : st.colorWaveSeq,
            layers: {
              ...st.layers,
              cad: idx >= 0 && idx < 6,
              ortho: idx >= 0,
              dro: idx >= 0 && idx < 6,
              gnss: idx >= 0 && idx < 6,
              mun: idx >= 0 && idx < 6,
              conf: idx >= 4,
            },
            consoleLogs: [
              ...st.consoleLogs,
              ...payload.logs.map(([tag, msg, tone]) => ({
                id: logSeq++,
                tag,
                msg,
                tone: (tone === 'ok' ? 'ok' : 'normal') as 'ok' | 'normal',
              })),
            ].slice(-7),
          }));
        });

        es.addEventListener('complete', (ev: MessageEvent) => {
          const payload = JSON.parse(ev.data) as {
            summary: RegionSummary;
            geojson: ParcelsGeoJSONResponse;
          };
          // Mark complete & close EventSource synchronously before async audit fetch so onerror never fires cleanup(false)
          cleanup(true);
          const nextSummary = payload.summary;
          set({
            pipelineRunning: false,
            neutralMask: false,
            baseGeojson: payload.geojson,
            geojson: get().previewDirty ? rescoreGeoJSONLocal(payload.geojson, get().tuning) : payload.geojson,
            summary: nextSummary,
            runNumber: nextSummary.run_number,
            stageStates: PIPELINE_STAGES.map(() => 'done'),
            stageDetails: computeStageDetails(nextSummary),
            bannerProgress: 0,
            bannerText: `Reconciled · ${nextSummary.total_parcels} parcels · ${Math.round(nextSummary.engine_ms)} ms`,
          });
          void fetchAuditApi()
            .then((audit) => set({ auditLog: audit }))
            .catch(() => {});
        });

        es.onerror = () => cleanup(false);
      });

      if (sseCompleted) {
        await sleep(2200);
        set({ consoleVisible: false });
        return;
      }
    }

    // Stage 1: Ingestion (2.4s) - Demo / offline fallback
    pushLog('ingest', `cadastral.geojson · ${s.cadastral_count} polygons · EPSG:32643`);
    set((st) => ({ layers: { ...st.layers, cad: true } }));
    await sleep(600);
    pushLog('ingest', `drone_vectors.geojson · ${s.drone_count} polygons · EPSG:32643`);
    set((st) => ({ layers: { ...st.layers, ortho: true, dro: true } }));
    await sleep(750);
    pushLog('ingest', `gnss_points.csv · ${s.gnss_count} points · EPSG:4326`);
    set((st) => ({ layers: { ...st.layers, gnss: true } }));
    await sleep(500);
    pushLog('ingest', `municipal_records.csv · ${s.municipal_count} records · attributes only`);
    set((st) => ({ layers: { ...st.layers, mun: true } }));
    await sleep(550);

    // Stage 2: Geo-processing (1.5s)
    set((st) => ({
      bannerText: 'Stage 2 of 7 · Geo-processing',
      bannerProgress: (2 / 7) * 100,
      stageStates: st.stageStates.map((_, i) => (i === 0 ? 'done' : i === 1 ? 'run' : 'idle')),
      stageDetails: st.stageDetails.map((d, i) => (i === 0 ? details[0] : d)),
      scanSweepSeq: st.scanSweepSeq + 1,
    }));
    pushLog('geo', 'reproject to EPSG:4326 for storage, EPSG:32643 for area and perimeter');
    await sleep(550);
    pushLog('geo', `validated ${s.valid_geometries_count} of ${s.cadastral_count} cadastral geometries`);
    await sleep(950);

    // Stage 3: Spatial database (0.9s)
    set((st) => ({
      bannerText: 'Stage 3 of 7 · Spatial database',
      bannerProgress: (3 / 7) * 100,
      stageStates: st.stageStates.map((_, i) => (i < 2 ? 'done' : i === 2 ? 'run' : 'idle')),
      stageDetails: st.stageDetails.map((d, i) => (i === 1 ? details[1] : d)),
    }));
    pushLog('db', 'schema ready: parcels, source_records, conflict_logs');
    await sleep(450);
    pushLog(
      'db',
      `${(s.cadastral_count + s.drone_count + s.gnss_count + s.municipal_count).toLocaleString('en-IN')} source rows ${get().demoMode ? 'staged (demo mode)' : 'committed to spatial DB'}`
    );
    await sleep(450);

    // Stage 4: GeoAI matching (1.9s)
    set((st) => ({
      bannerText: 'Stage 4 of 7 · GeoAI spatial matching',
      bannerProgress: (4 / 7) * 100,
      stageStates: st.stageStates.map((_, i) => (i < 3 ? 'done' : i === 3 ? 'run' : 'idle')),
      stageDetails: st.stageDetails.map((d, i) => (i === 2 ? details[2] : d)),
      flashWaveSeq: st.flashWaveSeq + 1,
    }));
    pushLog('geoai', 'IoU matching of unlabeled drone polygons to cadastral parcels');
    await sleep(850);
    pushLog('geoai', `${s.drone_matched_count} of ${s.drone_count} drone polygons matched`);
    await sleep(500);
    pushLog('geoai', `municipal join: ${s.municipal_by_id_count} by ID, ${s.municipal_by_geo_count} by location`);
    await sleep(500);

    // Stage 5: Conflict detection (1.7s)
    set((st) => ({
      bannerText: 'Stage 5 of 7 · Conflict detection',
      bannerProgress: (5 / 7) * 100,
      stageStates: st.stageStates.map((_, i) => (i < 4 ? 'done' : i === 4 ? 'run' : 'idle')),
      stageDetails: st.stageDetails.map((d, i) => (i === 3 ? details[3] : d)),
      layers: { ...st.layers, conf: true },
    }));
    const ic = s.issue_counts;
    pushLog(
      'conflict',
      `overlap ${ic['Overlap'] || 0} · boundary deviation ${ic['Boundary deviation'] || 0}`
    );
    await sleep(800);
    pushLog(
      'conflict',
      `area ${ic['Area mismatch'] || 0} · owner ${ic['Owner mismatch'] || 0} · survey no. ${ic['Survey no. mismatch'] || 0} · gaps ${(ic['Missing municipal record'] || 0) + (ic['No drone coverage'] || 0)}`
    );
    await sleep(900);

    // Stage 6: Confidence scoring (2.2s)
    const ws = get().tuning.w1 + get().tuning.w2 + get().tuning.w3 || 1;
    set((st) => ({
      bannerText: 'Stage 6 of 7 · Confidence scoring',
      bannerProgress: (6 / 7) * 100,
      stageStates: st.stageStates.map((_, i) => (i < 5 ? 'done' : i === 5 ? 'run' : 'idle')),
      stageDetails: st.stageDetails.map((d, i) => (i === 4 ? details[4] : d)),
      neutralMask: false,
      colorWaveSeq: st.colorWaveSeq + 1,
    }));
    pushLog(
      'score',
      `weights ${(get().tuning.w1 / ws).toFixed(2)} / ${(get().tuning.w2 / ws).toFixed(2)} / ${(get().tuning.w3 / ws).toFixed(2)} · green >= ${get().tuning.green.toFixed(2)} · red < ${get().tuning.red.toFixed(2)}`
    );
    await sleep(1600);
    pushLog('score', `${s.green_count} verified · ${s.yellow_count} minor · ${s.red_count} major`, 'ok');
    await sleep(550);

    // Stage 7: WebGIS (0.5s)
    set((st) => ({
      bannerText: 'Stage 7 of 7 · WebGIS',
      bannerProgress: 100,
      stageStates: st.stageStates.map((_, i) => (i < 6 ? 'done' : 'run')),
      stageDetails: st.stageDetails.map((d, i) => (i === 5 ? details[5] : d)),
      layers: { ...st.layers, cad: false, dro: false, gnss: false, mun: false },
    }));
    await sleep(500);

    // Trigger real backend SSE/sync when online to refresh DB audit log
    let nextSummary = s;
    let nextRunNo = get().runNumber + 1;
    if (!get().demoMode) {
      try {
        const res = await fetch('/api/v1/sync', { method: 'POST' });
        if (res.ok) {
          const syncBody = await res.json();
          nextSummary = syncBody.summary;
          const audit = await fetchAuditApi();
          set({
            geojson: get().previewDirty
              ? rescoreGeoJSONLocal(syncBody.geojson, get().tuning)
              : syncBody.geojson,
            baseGeojson: syncBody.geojson,
            summary: nextSummary,
            auditLog: audit,
          });
          nextRunNo = nextSummary.run_number;
        }
      } catch {
        // Keep local state if network dropped mid-run
      }
    } else {
      const nowIso = new Date().toISOString();
      set((st) => ({
        auditLog: [
          {
            id: `demo-run-${nextRunNo}`,
            recorded_at: nowIso,
            actor: 'system (demo)',
            parcel_id: null,
            from_status: null,
            to_status: null,
            summary: `Pipeline run #${nextRunNo}: ${s.total_parcels} parcels classified (${s.green_count} Green, ${s.yellow_count} Yellow, ${s.red_count} Red)`,
            trigger: 'Pipeline re-run (Demo Mode)',
          },
          ...st.auditLog,
        ],
      }));
    }

    pushLog('done', `reconciled in ${Math.round(nextSummary.engine_ms)} ms engine time`, 'ok');
    set({
      pipelineRunning: false,
      runNumber: nextRunNo,
      stageStates: PIPELINE_STAGES.map(() => 'done'),
      stageDetails: computeStageDetails(nextSummary),
      bannerProgress: 0,
      bannerText: `Reconciled · ${nextSummary.total_parcels} parcels · ${Math.round(nextSummary.engine_ms)} ms`,
    });

    await sleep(2200);
    set({ consoleVisible: false });
  },

  applyNextBatch: async () => {
    const nextBatch = get().batchNo + 1;
    if (get().pipelineRunning || nextBatch > 3 || !get().baseGeojson) return;

    const prevBase = get().baseGeojson!;
    const beforeStatus = new Map(prevBase.features.map((f) => [f.properties.parcel_id, f.properties.status_code]));
    const beforeSummary = prevBase.metadata.summary;

    set({
      pipelineRunning: true,
      syncPulse: false,
      bannerProgress: 25,
      bannerText: `Re-sync · Batch ${nextBatch} of 3`,
      scanSweepSeq: get().scanSweepSeq + 1,
      consoleVisible: true,
      consoleLogs: [{ id: logSeq++, tag: 'ingest', msg: `Applying update batch ${nextBatch} of 3…` }],
    });

    await sleep(750);

    let nextBase: ParcelsGeoJSONResponse | null = null;
    let triggerName = `Update batch ${nextBatch}`;

    if (!get().demoMode) {
      try {
        const res = await applyBatchApi(nextBatch);
        nextBase = res.geojson;
        triggerName = res.trigger;
        const [conflicts, audit] = await Promise.all([fetchConflictsApi(), fetchAuditApi()]);
        set({ conflictsLog: conflicts, auditLog: audit });
      } catch {
        // Fall back to demo batches if backend disappeared
      }
    }

    if (!nextBase && get().demoBatches) {
      const b = get().demoBatches!.batches.find((x) => x.batch_no === nextBatch);
      if (b) {
        nextBase = b.geojson;
        triggerName = `${b.name} (${b.description.toLowerCase()})`;
        const nowIso = new Date().toISOString();
        const prevMap = new Map(prevBase.features.map((f) => [f.properties.parcel_id, f.properties.status_code]));
        const newAudit: AuditEntry[] = [];
        for (const feat of nextBase.features) {
          const prevSt = prevMap.get(feat.properties.parcel_id);
          if (prevSt && prevSt !== feat.properties.status_code) {
            newAudit.push({
              id: `demo-ch-${Date.now()}-${feat.properties.parcel_id}`,
              recorded_at: nowIso,
              actor: 'system (demo)',
              parcel_id: feat.properties.parcel_id,
              from_status: prevSt,
              to_status: feat.properties.status_code,
              summary: null,
              trigger: triggerName,
            });
          }
        }
        const sa = nextBase.metadata.summary;
        const nextRunNo = get().runNumber + 1;
        newAudit.unshift({
          id: `demo-run-${nextRunNo}`,
          recorded_at: nowIso,
          actor: 'system (demo)',
          parcel_id: null,
          from_status: null,
          to_status: null,
          summary: `Pipeline run #${nextRunNo}: ${sa.total_parcels} parcels classified (${sa.green_count} Green, ${sa.yellow_count} Yellow, ${sa.red_count} Red)`,
          trigger: triggerName,
        });

        // Update offline conflict log resolution status
        const activeConflictKeys = new Set<string>();
        const freshRows: ConflictLogRow[] = [];
        for (const feat of nextBase.features) {
          for (const c of feat.properties.conflicts) {
            const key = `${feat.properties.parcel_id}-${c.kind}-${c.other_parcel_id ?? ''}`;
            activeConflictKeys.add(key);
            freshRows.push({
              id: key,
              parcel_id: feat.properties.parcel_id,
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
        const prevResolved = get().conflictsLog.map((c) =>
          activeConflictKeys.has(String(c.id))
            ? c
            : { ...c, resolved: true, resolved_at: c.resolved_at || nowIso, resolved_by: triggerName }
        );
        const existingIds = new Set(prevResolved.map((c) => String(c.id)));
        const mergedConflicts = [
          ...prevResolved,
          ...freshRows.filter((r) => !existingIds.has(String(r.id))),
        ];

        set((st) => ({
          auditLog: [...newAudit, ...st.auditLog],
          conflictsLog: mergedConflicts,
        }));
      }
    }

    if (!nextBase) {
      set({ pipelineRunning: false, consoleVisible: false, bannerProgress: 0 });
      return;
    }

    const activeGeo = get().previewDirty ? rescoreGeoJSONLocal(nextBase, get().tuning) : nextBase;
    const afterSummary = activeGeo.metadata.summary;
    const improved = activeGeo.features
      .filter(
        (f) =>
          SEV_ORDER[beforeStatus.get(f.properties.parcel_id) ?? 'G'] <
          SEV_ORDER[f.properties.status_code]
      )
      .map((f) => f.properties.parcel_id);

    const changedCount = activeGeo.features.filter(
      (f) => beforeStatus.get(f.properties.parcel_id) !== f.properties.status_code
    ).length;

    set((st) => ({
      baseGeojson: nextBase,
      geojson: activeGeo,
      summary: afterSummary,
      batchNo: nextBatch,
      runNumber: afterSummary.run_number || st.runNumber + 1,
      pingIds: improved,
      bannerProgress: 100,
      consoleLogs: [
        ...st.consoleLogs,
        {
          id: logSeq++,
          tag: 'geoai',
          msg: `re-matched and re-scored region in ${Math.round(afterSummary.engine_ms)} ms`,
        },
        {
          id: logSeq++,
          tag: 'done',
          msg: `Green ${beforeSummary.green_count} → ${afterSummary.green_count} · Red ${beforeSummary.red_count} → ${afterSummary.red_count}`,
          tone: 'ok' as const,
        },
      ].slice(-7),
      stageStates: PIPELINE_STAGES.map(() => 'done'),
      stageDetails: computeStageDetails(afterSummary),
    }));

    get().addToast(
      `Update ${nextBatch}: ${changedCount} parcels changed status. Green ${beforeSummary.green_count} to ${afterSummary.green_count}, Red ${beforeSummary.red_count} to ${afterSummary.red_count}.`
    );

    await sleep(1400);
    set({
      pipelineRunning: false,
      pingIds: [],
      bannerProgress: 0,
      bannerText: `Reconciled · ${afterSummary.total_parcels} parcels · ${Math.round(afterSummary.engine_ms)} ms`,
    });
    await sleep(1600);
    set({ consoleVisible: false });
  },

  queueParcel: async (parcelId) => {
    set((st) => ({ queuedIds: { ...st.queuedIds, [parcelId]: true } }));
    if (!get().demoMode) {
      try {
        await queueParcelApi(parcelId);
        const audit = await fetchAuditApi();
        set({ auditLog: audit });
      } catch {
        // ignore
      }
    } else {
      set((st) => ({
        auditLog: [
          {
            id: `demo-q-${Date.now()}`,
            recorded_at: new Date().toISOString(),
            actor: 'reviewer (demo)',
            parcel_id: parcelId,
            from_status: null,
            to_status: null,
            summary: `Queued ${parcelId} for field re-survey`,
            trigger: 'Manual review',
          },
          ...st.auditLog,
        ],
      }));
    }
    get().addToast(`${parcelId} queued for field re-survey`);
  },

  startTour: () => {
    const fc = get().geojson;
    if (!fc || get().pipelineRunning) return;
    const steps = buildTourStepsFromGeojson(fc);
    set({ tourActive: true, tourStepIdx: 0, tourSteps: steps });
    const first = steps[0];
    if (first.parcelId) {
      void get().selectParcel(first.parcelId, { fly: true });
    } else {
      void get().selectParcel(null);
      get().requestFit();
    }
  },

  stepTour: (delta) => {
    const { tourSteps, tourStepIdx, batchNo } = get();
    const nextIdx = tourStepIdx + delta;
    if (nextIdx < 0) return;
    if (nextIdx >= tourSteps.length) {
      const wasLast = tourStepIdx === tourSteps.length - 1;
      get().endTour();
      if (wasLast && batchNo < 3) {
        void get().applyNextBatch();
      }
      return;
    }
    set({ tourStepIdx: nextIdx });
    const step = tourSteps[nextIdx];
    if (step.parcelId) {
      void get().selectParcel(step.parcelId, { fly: true });
    } else {
      void get().selectParcel(null);
      get().requestFit();
    }
  },

  endTour: () => {
    set((st) => ({
      tourActive: false,
      syncPulse: st.batchNo < 3,
      selectedId: null,
    }));
  },
}));

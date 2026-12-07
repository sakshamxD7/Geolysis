import React, { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { getOrthomosaicUrl } from '../lib/api';
import { useGeolysisStore } from '../store/useGeolysisStore';
import type { ColorMode, ParcelFeature, StatusCode } from '../types/geolysis';

const STATUS_LABELS: Record<StatusCode, string> = {
  G: 'Verified',
  Y: 'Minor conflict',
  R: 'Major conflict',
};

function createHatchCanvas(bg: string, lineColor: string, size = 8, reverse = false): ImageData {
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (!reverse) {
    ctx.moveTo(0, size);
    ctx.lineTo(size, 0);
    ctx.moveTo(-size / 2, size / 2);
    ctx.lineTo(size / 2, -size / 2);
    ctx.moveTo(size / 2, size * 1.5);
    ctx.lineTo(size * 1.5, size / 2);
  } else {
    ctx.moveTo(0, 0);
    ctx.lineTo(size, size);
    ctx.moveTo(-size / 2, size / 2);
    ctx.lineTo(size / 2, size * 1.5);
    ctx.moveTo(size / 2, -size / 2);
    ctx.lineTo(size * 1.5, size / 2);
  }
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

function bboxFromRing(ring: number[][]): [[number, number], [number, number]] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}

export const MapStage: React.FC = () => {
  const {
    geojson,
    summary,
    demoMode,
    selectedId,
    flyRequestSeq,
    fitRequestSeq,
    colorMode,
    layers,
    tuning,
    pipelineRunning,
    neutralMask,
    flashWaveSeq,
    colorWaveSeq,
    scanSweepSeq,
    pingIds,
    bannerText,
    bannerProgress,
    consoleVisible,
    consoleLogs,
    tourActive,
    tourStepIdx,
    tourSteps,
    toasts,
    batchNo,
    selectParcel,
    setColorMode,
    stepTour,
    endTour,
  } = useGeolysisStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapReadyRef = useRef(false);
  const hoveredIdRef = useRef<string | null>(null);
  const prevOrthoUrlRef = useRef<string | null>(null);
  const geojsonRef = useRef(geojson);
  geojsonRef.current = geojson;

  const [coordsText, setCoordsText] = useState('26.91170°N 75.74400°E');
  const [scaleBar, setScaleBar] = useState({ widthPx: 80, label: '100 m' });
  const [tooltip, setTooltip] = useState<{
    show: boolean;
    x: number;
    y: number;
    id: string;
    score: string;
    status: string;
  }>({ show: false, x: 0, y: 0, id: '', score: '', status: '' });
  const [pingScreens, setPingScreens] = useState<Array<{ id: string; x: number; y: number }>>([]);
  const [zoomLabels, setZoomLabels] = useState<Array<{ id: string; label: string; x: number; y: number }>>([]);
  const [gapLabelPos, setGapLabelPos] = useState<{ x: number; y: number } | null>(null);

  const updateProjectedOverlays = (map: maplibregl.Map) => {
    const fc = geojsonRef.current;
    if (!fc) return;
    // Project NO DRONE COVERAGE label into bottom-center of NE gap box
    const gapPts = fc.metadata.gap_polygon_wgs84;
    if (gapPts && gapPts.length >= 3) {
      const midLon = (gapPts[0][0] + gapPts[2][0]) / 2;
      const botLat = Math.min(gapPts[0][1], gapPts[2][1]);
      const gp = map.project([midLon, botLat]);
      setGapLabelPos({ x: gp.x, y: gp.y - 12 });
    }
    if (map.getZoom() >= 16.5) {
      const w = containerRef.current?.clientWidth ?? 1200;
      const h = containerRef.current?.clientHeight ?? 800;
      const visible: Array<{ id: string; label: string; x: number; y: number }> = [];
      for (const f of fc.features) {
        const pt = map.project(f.properties.centroid);
        if (pt.x >= -20 && pt.x <= w + 20 && pt.y >= -20 && pt.y <= h + 20) {
          visible.push({
            id: f.properties.parcel_id,
            label: f.properties.parcel_id.replace('KH-', ''),
            x: pt.x,
            y: pt.y,
          });
        }
      }
      setZoomLabels(visible);
    } else {
      setZoomLabels([]);
    }
  };

  const updateScaleBar = (map: maplibregl.Map) => {
    const center = map.getCenter();
    const zoom = map.getZoom();
    const metersPerPixel =
      (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, zoom);
    const opts = [5, 10, 20, 50, 100, 200, 500];
    let chosen = opts[0];
    for (const o of opts) {
      if (o / metersPerPixel <= 115) chosen = o;
    }
    setScaleBar({
      widthPx: Math.max(24, Math.round(chosen / metersPerPixel)),
      label: `${chosen} m`,
    });
  };

  // Build derived GeoJSON FeatureCollections for MapLibre sources
  const derivedSources = useMemo(() => {
    if (!geojson) return null;

    const cadFeatures = geojson.features.map((f) => ({
      type: 'Feature' as const,
      id: f.properties.parcel_id,
      properties: { parcel_id: f.properties.parcel_id },
      geometry: f.properties.cadastral_geom,
    }));

    const droFeatures = geojson.features
      .filter((f) => f.properties.drone_geom != null)
      .map((f) => ({
        type: 'Feature' as const,
        properties: { parcel_id: f.properties.parcel_id },
        geometry: f.properties.drone_geom!,
      }));

    const gnssFeatures = geojson.features.flatMap((f) =>
      f.properties.gnss_points.map((pt, idx) => ({
        type: 'Feature' as const,
        properties: { parcel_id: f.properties.parcel_id, idx },
        geometry: pt,
      }))
    );

    const munFeatures = geojson.features
      .filter((f) => f.properties.municipal_pin != null)
      .map((f) => ({
        type: 'Feature' as const,
        properties: { parcel_id: f.properties.parcel_id },
        geometry: f.properties.municipal_pin!,
      }));

    const gapCollection = {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: { label: 'NO DRONE COVERAGE' },
          geometry: {
            type: 'Polygon' as const,
            coordinates: [geojson.metadata.gap_polygon_wgs84],
          },
        },
      ],
    };

    const parcelCollection = {
      type: 'FeatureCollection' as const,
      features: geojson.features.map((f) => ({
        type: 'Feature' as const,
        id: f.properties.parcel_id,
        properties: {
          parcel_id: f.properties.parcel_id,
          status_code: f.properties.status_code,
          confidence_score: f.properties.confidence_score,
          hausdorff_m: f.properties.metrics.hausdorff_m ?? -1,
        },
        geometry: f.geometry,
      })),
    };

    return {
      parcelCollection,
      cadCollection: { type: 'FeatureCollection' as const, features: cadFeatures },
      droCollection: { type: 'FeatureCollection' as const, features: droFeatures },
      gnssCollection: { type: 'FeatureCollection' as const, features: gnssFeatures },
      munCollection: { type: 'FeatureCollection' as const, features: munFeatures },
      gapCollection,
      overlapsCollection: geojson.overlaps,
      deviationsCollection: geojson.deviations,
    };
  }, [geojson]);

  // Initialize MapLibre GL JS once geojson metadata is available
  useEffect(() => {
    if (!containerRef.current || mapRef.current || !geojson || !derivedSources) return;

    const bounds = geojson.metadata.bounds_wgs84;
    const orthoUrl = getOrthomosaicUrl(geojson.metadata.ortho_variant || 'drone_orthomosaic.png', demoMode);
    prevOrthoUrlRef.current = orthoUrl;

    const map = new maplibregl.Map({
      container: containerRef.current,
      attributionControl: false,
      style: {
        version: 8,
        sources: {},
        layers: [
          {
            id: 'survey-bg',
            type: 'background',
            paint: { 'background-color': '#070c13' },
          },
        ],
      },
      bounds: [bounds.sw, bounds.ne],
      fitBoundsOptions: { padding: 28 },
      minZoom: 14,
      maxZoom: 20,
      dragRotate: false,
      pitchWithRotate: false,
    });

    mapRef.current = map;

    map.on('load', () => {
      mapReadyRef.current = true;
      map.addImage('hatch-red', createHatchCanvas('rgba(198,40,40,0.38)', '#ff6b61', 8, false));
      map.addImage('hatch-gap', createHatchCanvas('rgba(24,28,34,0.65)', 'rgba(160,180,210,0.42)', 10, true));

      // Local orthomosaic raster image overlay
      map.addSource('ortho-src', {
        type: 'image',
        url: orthoUrl,
        coordinates: [bounds.nw, bounds.ne, bounds.se, bounds.sw],
      });
      map.addLayer({
        id: 'ortho-lyr',
        type: 'raster',
        source: 'ortho-src',
        paint: {
          'raster-opacity': 1,
          'raster-saturation': -0.1,
          'raster-brightness-max': 0.92,
        },
      });

      // NE no-drone coverage hatched zone
      map.addSource('gap-src', { type: 'geojson', data: derivedSources.gapCollection });
      map.addLayer({
        id: 'gap-fill',
        type: 'fill',
        source: 'gap-src',
        paint: { 'fill-pattern': 'hatch-gap', 'fill-opacity': 0.85 },
      });
      map.addLayer({
        id: 'gap-line',
        type: 'line',
        source: 'gap-src',
        paint: {
          'line-color': 'rgba(169,196,255,0.42)',
          'line-width': 1,
          'line-dasharray': [4, 4],
        },
      });

      // Main parcels source (with promoteId for fast feature-state)
      map.addSource('parcels-src', {
        type: 'geojson',
        data: derivedSources.parcelCollection,
        promoteId: 'parcel_id',
      });
      map.addLayer({
        id: 'parcels-fill',
        type: 'fill',
        source: 'parcels-src',
        paint: {
          'fill-color': [
            'case',
            ['boolean', ['feature-state', 'flash'], false],
            '#7fa8ff',
            ['boolean', ['feature-state', 'neutral'], false],
            'rgba(255,255,255,0.06)',
            ['match', ['get', 'status_code'], 'G', '#2e7d32', 'Y', '#f9a825', 'R', '#c62828', '#62738c'],
          ],
          'fill-opacity': [
            'case',
            ['boolean', ['feature-state', 'flash'], false],
            0.55,
            ['boolean', ['feature-state', 'neutral'], false],
            0.12,
            ['match', ['get', 'status_code'], 'G', 0.34, 'Y', 0.4, 'R', 0.48, 0.2],
          ],
        },
      });
      map.addLayer({
        id: 'parcels-stroke',
        type: 'line',
        source: 'parcels-src',
        paint: {
          'line-color': [
            'case',
            ['boolean', ['feature-state', 'hovered'], false],
            '#ffffff',
            ['boolean', ['feature-state', 'flash'], false],
            '#ffffff',
            ['boolean', ['feature-state', 'neutral'], false],
            'rgba(255,255,255,0.28)',
            ['match', ['get', 'status_code'], 'G', '#6fdc7c', 'Y', '#ffc857', 'R', '#ff6b61', '#93a4bc'],
          ],
          'line-width': ['case', ['boolean', ['feature-state', 'hovered'], false], 2.2, 1.1],
        },
      });

      // Multi-source layers
      map.addSource('cad-src', { type: 'geojson', data: derivedSources.cadCollection });
      map.addLayer({
        id: 'cad-lyr',
        type: 'line',
        source: 'cad-src',
        layout: { visibility: 'none' },
        paint: { 'line-color': '#7fa8ff', 'line-width': 1.6, 'line-dasharray': [4, 2.5] },
      });

      map.addSource('dro-src', { type: 'geojson', data: derivedSources.droCollection });
      map.addLayer({
        id: 'dro-lyr',
        type: 'line',
        source: 'dro-src',
        layout: { visibility: 'none' },
        paint: { 'line-color': '#43d9c5', 'line-width': 1.5 },
      });

      map.addSource('gnss-src', { type: 'geojson', data: derivedSources.gnssCollection });
      map.addLayer({
        id: 'gnss-lyr',
        type: 'circle',
        source: 'gnss-src',
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': 3.5,
          'circle-color': '#c9a7ff',
          'circle-stroke-color': '#0a1019',
          'circle-stroke-width': 1,
        },
      });

      map.addSource('mun-src', { type: 'geojson', data: derivedSources.munCollection });
      map.addLayer({
        id: 'mun-lyr',
        type: 'circle',
        source: 'mun-src',
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': 4,
          'circle-color': '#f2f4f8',
          'circle-stroke-color': '#0a1019',
          'circle-stroke-width': 1.1,
        },
      });

      // Conflict layers (hatched overlaps + deviation vectors)
      map.addSource('ovl-src', { type: 'geojson', data: derivedSources.overlapsCollection });
      map.addLayer({
        id: 'ovl-fill',
        type: 'fill',
        source: 'ovl-src',
        paint: { 'fill-pattern': 'hatch-red', 'fill-opacity': 0.92 },
      });
      map.addLayer({
        id: 'ovl-line',
        type: 'line',
        source: 'ovl-src',
        paint: { 'line-color': '#ff6b61', 'line-width': 1.4 },
      });

      map.addSource('dev-src', { type: 'geojson', data: derivedSources.deviationsCollection });
      map.addLayer({
        id: 'dev-lyr',
        type: 'line',
        source: 'dev-src',
        paint: {
          'line-color': ['match', ['get', 'severity'], 'major', '#ff6b61', '#ffc857'],
          'line-width': 1.8,
        },
      });

      // Selected parcel overlays (glow, cadastral dashed, drone fill+line, gnss, municipal pin, marching ring)
      const emptyFC = { type: 'FeatureCollection' as const, features: [] };
      map.addSource('sel-cad-src', { type: 'geojson', data: emptyFC });
      map.addSource('sel-dro-src', { type: 'geojson', data: emptyFC });
      map.addSource('sel-pts-src', { type: 'geojson', data: emptyFC });

      map.addLayer({
        id: 'sel-glow',
        type: 'line',
        source: 'sel-cad-src',
        paint: { 'line-color': '#7fa8ff', 'line-width': 8, 'line-opacity': 0.35, 'line-blur': 4 },
      });
      map.addLayer({
        id: 'sel-dro-fill',
        type: 'fill',
        source: 'sel-dro-src',
        paint: { 'fill-color': '#43d9c5', 'fill-opacity': 0.14 },
      });
      map.addLayer({
        id: 'sel-dro-line',
        type: 'line',
        source: 'sel-dro-src',
        paint: { 'line-color': '#43d9c5', 'line-width': 2.2 },
      });
      map.addLayer({
        id: 'sel-cad-line',
        type: 'line',
        source: 'sel-cad-src',
        paint: { 'line-color': '#7fa8ff', 'line-width': 2.0, 'line-dasharray': [4, 2.5] },
      });
      map.addLayer({
        id: 'sel-ring',
        type: 'line',
        source: 'sel-cad-src',
        paint: { 'line-color': '#ffffff', 'line-width': 2.4, 'line-dasharray': [3, 2] },
      });
      map.addLayer({
        id: 'sel-pts-lyr',
        type: 'circle',
        source: 'sel-pts-src',
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'gnss', 4.5, 5.2],
          'circle-color': ['match', ['get', 'kind'], 'gnss', '#c9a7ff', '#f2f4f8'],
          'circle-stroke-color': '#0a1019',
          'circle-stroke-width': 1.2,
        },
      });

      updateScaleBar(map);
      updateProjectedOverlays(map);
    });

    map.on('mousemove', (e) => {
      setCoordsText(`${e.lngLat.lat.toFixed(5)}°N ${e.lngLat.lng.toFixed(5)}°E`);
      if (!mapReadyRef.current) return;
      const hits = map.queryRenderedFeatures(e.point, { layers: ['parcels-fill'] });
      const prev = hoveredIdRef.current;
      if (hits.length) {
        const pid = String(hits[0].properties?.parcel_id ?? '');
        map.getCanvas().style.cursor = 'pointer';
        if (prev && prev !== pid) {
          map.setFeatureState({ source: 'parcels-src', id: prev }, { hovered: false });
        }
        hoveredIdRef.current = pid;
        map.setFeatureState({ source: 'parcels-src', id: pid }, { hovered: true });
        const feat = geojsonRef.current?.features.find((f) => f.properties.parcel_id === pid);
        if (feat) {
          setTooltip({
            show: true,
            x: e.point.x,
            y: e.point.y,
            id: pid,
            score: feat.properties.confidence_score.toFixed(2),
            status: STATUS_LABELS[feat.properties.status_code],
          });
        }
      } else {
        map.getCanvas().style.cursor = '';
        if (prev) {
          map.setFeatureState({ source: 'parcels-src', id: prev }, { hovered: false });
          hoveredIdRef.current = null;
        }
        setTooltip((t) => (t.show ? { ...t, show: false } : t));
      }
    });

    map.on('mouseleave', 'parcels-fill', () => {
      if (hoveredIdRef.current && mapReadyRef.current) {
        map.setFeatureState({ source: 'parcels-src', id: hoveredIdRef.current }, { hovered: false });
        hoveredIdRef.current = null;
      }
      setTooltip((t) => (t.show ? { ...t, show: false } : t));
    });

    map.on('click', (e) => {
      if (!mapReadyRef.current) return;
      const hits = map.queryRenderedFeatures(e.point, { layers: ['parcels-fill'] });
      if (hits.length) {
        const pid = String(hits[0].properties?.parcel_id ?? '');
        if (pid) void selectParcel(pid, { fly: false });
      } else {
        void selectParcel(null);
      }
    });

    map.on('zoom', () => {
      updateScaleBar(map);
      updateProjectedOverlays(map);
    });
    map.on('move', () => {
      updateScaleBar(map);
      updateProjectedOverlays(map);
    });

    return () => {
      mapReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, [Boolean(geojson)]);

  // Update GeoJSON sources & orthomosaic image whenever data changes (e.g. tuning sliders or batch sync)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !derivedSources || !geojson) return;

    (map.getSource('parcels-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.parcelCollection);
    (map.getSource('cad-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.cadCollection);
    (map.getSource('dro-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.droCollection);
    (map.getSource('gnss-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.gnssCollection);
    (map.getSource('mun-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.munCollection);
    (map.getSource('ovl-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.overlapsCollection);
    (map.getSource('dev-src') as maplibregl.GeoJSONSource | undefined)?.setData(derivedSources.deviationsCollection);

    const orthoSrc = map.getSource('ortho-src') as maplibregl.ImageSource | undefined;
    const nextOrthoUrl = getOrthomosaicUrl(geojson.metadata.ortho_variant || 'drone_orthomosaic.png', demoMode);
    if (orthoSrc && nextOrthoUrl !== prevOrthoUrlRef.current) {
      prevOrthoUrlRef.current = nextOrthoUrl;
      const b = geojson.metadata.bounds_wgs84;
      orthoSrc.updateImage({
        url: nextOrthoUrl,
        coordinates: [b.nw, b.ne, b.se, b.sw],
      });
    }
  }, [derivedSources, geojson, demoMode]);

  // Update layer visibilities
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    const vis = (b: boolean) => (b ? 'visible' : 'none');

    if (map.getLayer('ortho-lyr')) {
      map.setPaintProperty('ortho-lyr', 'raster-opacity', layers.ortho ? 1 : 0);
    }
    ['parcels-fill', 'parcels-stroke'].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis(layers.parcels));
    });
    ['ovl-fill', 'ovl-line', 'dev-lyr'].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis(layers.conf));
    });
    if (map.getLayer('cad-lyr')) map.setLayoutProperty('cad-lyr', 'visibility', vis(layers.cad));
    if (map.getLayer('dro-lyr')) map.setLayoutProperty('dro-lyr', 'visibility', vis(layers.dro));
    if (map.getLayer('gnss-lyr')) map.setLayoutProperty('gnss-lyr', 'visibility', vis(layers.gnss));
    if (map.getLayer('mun-lyr')) map.setLayoutProperty('mun-lyr', 'visibility', vis(layers.mun));
  }, [layers]);

  // Update fill-color expression when ColorMode changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !map.getLayer('parcels-fill')) return;

    const baseFill: unknown =
      colorMode === 'status'
        ? ['match', ['get', 'status_code'], 'G', '#2e7d32', 'Y', '#f9a825', 'R', '#c62828', '#62738c']
        : colorMode === 'score'
          ? ['interpolate', ['linear'], ['get', 'confidence_score'], 0, '#c62828', 0.5, '#f9a825', 1, '#2e7d32']
          : [
              'case',
              ['<', ['get', 'hausdorff_m'], 0],
              '#6b7a8f',
              ['interpolate', ['linear'], ['get', 'hausdorff_m'], 0, '#2a3d54', 2, '#f9a825', 6, '#c62828'],
            ];

    map.setPaintProperty('parcels-fill', 'fill-color', [
      'case',
      ['boolean', ['feature-state', 'flash'], false],
      '#7fa8ff',
      ['boolean', ['feature-state', 'neutral'], false],
      'rgba(255,255,255,0.06)',
      baseFill,
    ]);

    const baseOpacity: unknown =
      colorMode === 'status'
        ? ['match', ['get', 'status_code'], 'G', 0.34, 'Y', 0.4, 'R', 0.48, 0.2]
        : colorMode === 'score'
          ? 0.56
          : ['case', ['<', ['get', 'hausdorff_m'], 0], 0.3, 0.62];

    map.setPaintProperty('parcels-fill', 'fill-opacity', [
      'case',
      ['boolean', ['feature-state', 'flash'], false],
      0.55,
      ['boolean', ['feature-state', 'neutral'], false],
      0.12,
      baseOpacity,
    ]);
  }, [colorMode]);

  // Neutral mask + left-to-right Color Wave & GeoAI Flash Wave
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !geojson) return;
    if (neutralMask) {
      for (const f of geojson.features) {
        map.setFeatureState({ source: 'parcels-src', id: f.properties.parcel_id }, { neutral: true });
      }
    }
  }, [neutralMask, geojson]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !geojson || flashWaveSeq === 0) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const minLon = geojson.metadata.bounds_wgs84.sw[0];
    const span = Math.max(1e-6, geojson.metadata.bounds_wgs84.ne[0] - minLon);

    geojson.features.forEach((f) => {
      const pid = f.properties.parcel_id;
      const frac = Math.max(0, Math.min(1, (f.properties.centroid[0] - minLon) / span));
      const delay = reduced ? 0 : Math.round(frac * 1250);
      setTimeout(() => {
        if (!mapReadyRef.current) return;
        map.setFeatureState({ source: 'parcels-src', id: pid }, { flash: true });
        setTimeout(() => {
          if (!mapReadyRef.current) return;
          map.setFeatureState({ source: 'parcels-src', id: pid }, { flash: false });
        }, 420);
      }, delay);
    });
  }, [flashWaveSeq]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !geojson || colorWaveSeq === 0) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const minLon = geojson.metadata.bounds_wgs84.sw[0];
    const span = Math.max(1e-6, geojson.metadata.bounds_wgs84.ne[0] - minLon);

    geojson.features.forEach((f) => {
      const pid = f.properties.parcel_id;
      const frac = Math.max(0, Math.min(1, (f.properties.centroid[0] - minLon) / span));
      const delay = reduced ? 0 : Math.round(frac * 1500);
      setTimeout(() => {
        if (!mapReadyRef.current) return;
        map.setFeatureState({ source: 'parcels-src', id: pid }, { neutral: false });
      }, delay);
    });
  }, [colorWaveSeq]);

  // Update selected parcel overlays & animate marching dashed ring
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !geojson) return;
    const feat: ParcelFeature | undefined = selectedId
      ? geojson.features.find((f) => f.properties.parcel_id === selectedId)
      : undefined;

    const emptyFC = { type: 'FeatureCollection' as const, features: [] };
    if (!feat) {
      (map.getSource('sel-cad-src') as maplibregl.GeoJSONSource | undefined)?.setData(emptyFC);
      (map.getSource('sel-dro-src') as maplibregl.GeoJSONSource | undefined)?.setData(emptyFC);
      (map.getSource('sel-pts-src') as maplibregl.GeoJSONSource | undefined)?.setData(emptyFC);
      return;
    }

    (map.getSource('sel-cad-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: feat.properties.cadastral_geom }],
    });
    (map.getSource('sel-dro-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: feat.properties.drone_geom
        ? [{ type: 'Feature', properties: {}, geometry: feat.properties.drone_geom }]
        : [],
    });

    const pts = [
      ...feat.properties.gnss_points.map((pt) => ({
        type: 'Feature' as const,
        properties: { kind: 'gnss' },
        geometry: pt,
      })),
      ...(feat.properties.municipal_pin
        ? [{ type: 'Feature' as const, properties: { kind: 'mun' }, geometry: feat.properties.municipal_pin }]
        : []),
    ];
    (map.getSource('sel-pts-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: pts,
    });

    // Subtle marching-ants animation on selection ring
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const seq = [
      [0, 4, 3],
      [0.5, 4, 2.5],
      [1, 4, 2],
      [1.5, 4, 1.5],
      [2, 4, 1],
      [2.5, 4, 0.5],
      [3, 4, 0],
      [0, 0.5, 3, 3.5],
      [0, 1, 3, 3],
      [0, 1.5, 3, 2.5],
      [0, 2, 3, 2],
      [0, 2.5, 3, 1.5],
      [0, 3, 3, 1],
      [0, 3.5, 3, 0.5],
    ];
    let step = 0;
    const timer = setInterval(() => {
      if (mapReadyRef.current && map.getLayer('sel-ring')) {
        map.setPaintProperty('sel-ring', 'line-dasharray', seq[step]);
        step = (step + 1) % seq.length;
      }
    }, 65);
    return () => clearInterval(timer);
  }, [selectedId, geojson]);

  // Camera fly-to on explicit selection
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedId || !geojson || flyRequestSeq === 0) return;
    const feat = geojson.features.find((f) => f.properties.parcel_id === selectedId);
    if (!feat) return;
    const ring = [
      ...feat.properties.cadastral_geom.coordinates[0],
      ...(feat.properties.drone_geom?.coordinates[0] ?? []),
    ];
    const [sw, ne] = bboxFromRing(ring);
    map.fitBounds([sw, ne], { padding: 135, duration: 850, maxZoom: 18.4 });
  }, [flyRequestSeq]);

  // Fit region bounds on request
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !geojson || fitRequestSeq === 0) return;
    const b = geojson.metadata.bounds_wgs84;
    map.fitBounds([b.sw, b.ne], { padding: 28, duration: 600 });
  }, [fitRequestSeq]);

  // Project centroid pings to screen coordinates after batch sync
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !geojson || pingIds.length === 0) {
      setPingScreens([]);
      return;
    }
    const pts = pingIds
      .map((pid) => geojson.features.find((f) => f.properties.parcel_id === pid))
      .filter((f): f is ParcelFeature => Boolean(f))
      .map((f) => {
        const px = map.project(f.properties.centroid);
        return { id: f.properties.parcel_id, x: px.x, y: px.y };
      });
    setPingScreens(pts);
  }, [pingIds, geojson]);

  const currentTourStep = tourActive ? tourSteps[tourStepIdx] : null;

  return (
    <main
      id="stage"
      className="stage-area relative overflow-hidden rounded-[16px] border border-[rgba(150,178,220,0.28)] bg-[#070c13] shadow-[0_30px_80px_-30px_#000]"
      style={{ gridArea: 'stage' }}
    >
      {/* MapLibre WebGL Container */}
      <div
        ref={containerRef}
        className="absolute inset-0 w-full h-full"
        aria-label="Interactive WebGIS parcel map"
      />

      {/* Crisp projected NO DRONE COVERAGE label & zoomed parcel short IDs (zero external glyphs) */}
      {gapLabelPos && (
        <div
          className="absolute z-[3] pointer-events-none -translate-x-1/2 mono text-[10px] tracking-[0.18em] text-[#d6e2f5] bg-[#070c13]/80 border border-[rgba(150,178,220,0.22)] px-2 py-[2px] rounded whitespace-nowrap"
          style={{ left: gapLabelPos.x, top: gapLabelPos.y - 4 }}
        >
          NO DRONE COVERAGE
        </div>
      )}
      {layers.parcels &&
        zoomLabels.map((lbl) => (
          <span
            key={lbl.id}
            className="absolute z-[3] pointer-events-none -translate-x-1/2 -translate-y-1/2 mono text-[10px] font-medium text-white"
            style={{
              left: lbl.x,
              top: lbl.y,
              textShadow: '0 1px 3px rgba(0,0,0,0.9), 0 0 2px rgba(0,0,0,0.9)',
            }}
          >
            {lbl.label}
          </span>
        ))}

      {/* Luminous scan sweep during Geo-processing / Sync */}
      {scanSweepSeq > 0 && <div key={scanSweepSeq} className="scan-beam go" />}

      {/* Expanding green ping rings after sync improvement */}
      {pingScreens.map((pg, idx) => (
        <span
          key={`${pg.id}-${idx}`}
          className="absolute pointer-events-none z-[5] w-10 h-10 -ml-5 -mt-5 rounded-full border-2 border-[#6fdc7c] animate-ping"
          style={{ left: pg.x, top: pg.y, animationDuration: '1.4s', animationIterationCount: 1 }}
        />
      ))}

      {/* Top-Left: Map Colouring Segmented Switch */}
      <div
        className="absolute z-[5] left-3 top-3 hud-pane flex p-[3px] gap-[2px]"
        role="group"
        aria-label="Map colouring"
      >
        {(
          [
            { key: 'status', label: 'Status' },
            { key: 'score', label: 'Score' },
            { key: 'dev', label: 'Deviation' },
          ] as Array<{ key: ColorMode; label: string }>
        ).map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => setColorMode(m.key)}
            className={`h-7 px-3 rounded-[9px] text-[12px] font-medium transition-colors ${
              colorMode === m.key
                ? 'bg-[#7fa8ff]/20 text-[#e9eff8]'
                : 'text-[#93a4bc] hover:text-[#e9eff8]'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Top-Right: Zoom & Fit Controls */}
      <div className="absolute z-[5] right-3 top-3 hud-pane grid">
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => mapRef.current?.zoomIn({ duration: 250 })}
          className="w-[34px] h-[34px] grid place-items-center rounded-[10px] text-[17px] leading-none hover:bg-[#7fa8ff]/[0.18]"
        >
          +
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => mapRef.current?.zoomOut({ duration: 250 })}
          className="w-[34px] h-[34px] grid place-items-center rounded-[10px] text-[17px] leading-none hover:bg-[#7fa8ff]/[0.18]"
        >
          &minus;
        </button>
        <button
          type="button"
          aria-label="Fit to region"
          onClick={() => {
            const b = geojson?.metadata.bounds_wgs84;
            if (b) mapRef.current?.fitBounds([b.sw, b.ne], { padding: 28, duration: 550 });
          }}
          className="w-[34px] h-[34px] grid place-items-center rounded-[10px] text-[13px] leading-none hover:bg-[#7fa8ff]/[0.18]"
        >
          &#9635;
        </button>
      </div>

      {/* Top-Centre: Status Banner */}
      <div
        id="banner"
        className="absolute z-[6] left-1/2 top-3 -translate-x-1/2 hud-pane px-[14px] pt-[7px] pb-[9px] min-w-[300px] text-center text-[12px] overflow-hidden"
      >
        <div
          className={`mono text-[11.5px] tracking-[0.04em] flex gap-[9px] justify-center items-center ${
            pipelineRunning ? 'text-[#e9eff8]' : 'text-[#93a4bc]'
          }`}
        >
          {!pipelineRunning && <span className="livedot" />}
          <span>{bannerText}</span>
        </div>
        <div
          className="absolute left-0 bottom-0 h-[2px] transition-[width] duration-500"
          style={{
            width: `${bannerProgress}%`,
            background: 'linear-gradient(90deg, var(--accent), var(--src-drone))',
          }}
        />
      </div>

      {/* Floating Pipeline Console */}
      <div
        id="console"
        className={`absolute z-[6] left-3 bottom-[92px] w-[440px] max-w-[calc(100%-24px)] hud-pane px-[11px] py-[9px] mono text-[11px] leading-[1.55] text-[#93a4bc] pointer-events-none transition-all duration-300 ${
          consoleVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
        }`}
      >
        {consoleLogs.map((ln) => (
          <div key={ln.id} className="whitespace-nowrap overflow-hidden text-ellipsis">
            <span className="text-[#a9c4ff]">[{ln.tag}]</span>{' '}
            <span className={ln.tone === 'ok' ? 'text-[#6fdc7c]' : ''}>{ln.msg}</span>
          </div>
        ))}
      </div>

      {/* Bottom-Left: Scale Bar & Coordinates */}
      <div className="absolute z-[5] left-3 bottom-3 flex flex-col gap-[6px] items-start">
        <div className="hud-pane flex items-center gap-2 px-[10px] py-[6px] mono text-[11px] text-[#93a4bc]">
          <span
            className="block h-[6px] border border-[#e9eff8] border-t-0"
            style={{ width: `${scaleBar.widthPx}px` }}
          />
          <span>{scaleBar.label}</span>
        </div>
        <div className="hud-pane px-[10px] py-[6px] mono text-[11px] text-[#93a4bc]">{coordsText}</div>
      </div>

      {/* Bottom-Right: Compact Legend */}
      {summary && (
        <div
          id="legend"
          className="absolute z-[5] right-3 bottom-3 hud-pane px-3 py-[10px] grid gap-[6px] min-w-[180px]"
        >
          {[
            {
              label: 'Verified',
              color: '#2e7d32',
              count: summary.green_count,
              title: `score ≥ ${tuning.green.toFixed(2)}, no conflicts`,
            },
            {
              label: 'Minor conflict',
              color: '#f9a825',
              count: summary.yellow_count,
              title: `${tuning.red.toFixed(2)} to ${tuning.green.toFixed(2)}, or minor flag`,
            },
            {
              label: 'Major conflict',
              color: '#c62828',
              count: summary.red_count,
              title: `score < ${tuning.red.toFixed(2)}, overlap or major mismatch`,
            },
          ].map((r) => (
            <div
              key={r.label}
              title={r.title}
              className="grid grid-cols-[14px_1fr_auto] gap-[9px] items-center text-[12px]"
            >
              <i className="w-[14px] h-[14px] rounded-[4px]" style={{ background: r.color }} />
              <span className="text-[#e9eff8]">{r.label}</span>
              <b className="mono font-medium text-[13px]">{r.count}</b>
            </div>
          ))}
        </div>
      )}

      {/* Guided Tour Caption Card */}
      {tourActive && currentTourStep && (
        <div
          id="tourcap"
          className="absolute z-[7] left-1/2 bottom-[14px] -translate-x-1/2 w-[min(540px,calc(100%-360px))] min-w-[330px] hud-pane p-[14px_16px]"
        >
          <h4 className="disp text-[16px] font-semibold mb-1 text-[#e9eff8]">{currentTourStep.title}</h4>
          <p className="m-0 mb-[11px] text-[#93a4bc] text-[12.5px] leading-[1.5]">{currentTourStep.body}</p>
          <div className="flex items-center gap-2">
            <div className="flex gap-[5px] mr-auto">
              {tourSteps.map((_, idx) => (
                <i
                  key={idx}
                  className={`h-[6px] rounded-full transition-all ${
                    idx === tourStepIdx ? 'w-4 bg-[#7fa8ff]' : 'w-[6px] bg-[rgba(150,178,220,0.28)]'
                  }`}
                />
              ))}
            </div>
            <button
              id="tcPrev"
              type="button"
              disabled={tourStepIdx === 0}
              onClick={() => stepTour(-1)}
              className="h-[30px] px-[10px] rounded-[9px] border border-[rgba(150,178,220,0.28)] text-[12px] hover:bg-[#7fa8ff]/15 disabled:opacity-45"
            >
              Back
            </button>
            <button
              id="tcNext"
              type="button"
              onClick={() => stepTour(1)}
              className="h-[30px] px-[10px] rounded-[9px] border border-[#a9c4ff] text-[#07101f] text-[12px] font-semibold"
              style={{ background: 'linear-gradient(180deg, #9cbfff, #6b95f2)' }}
            >
              {tourStepIdx === tourSteps.length - 1 ? (batchNo < 3 ? 'Run sync' : 'Finish') : 'Next'}
            </button>
            <button
              id="tcExit"
              type="button"
              onClick={endTour}
              className="h-[30px] px-[10px] rounded-[9px] border border-[rgba(150,178,220,0.28)] text-[12px] hover:bg-[#7fa8ff]/15"
            >
              Exit
            </button>
          </div>
        </div>
      )}

      {/* Hover Tooltip */}
      {tooltip.show && (
        <div
          className="absolute z-[8] pointer-events-none px-[9px] py-[5px] rounded-[9px] bg-[#0d1520] border border-[rgba(150,178,220,0.28)] text-[12px] whitespace-nowrap shadow-xl"
          style={{ left: tooltip.x + 12, top: tooltip.y + 12 }}
        >
          <b className="mono font-medium">{tooltip.id}</b> &nbsp;{tooltip.score} &middot; {tooltip.status}
        </div>
      )}

      {/* Toasts */}
      <div
        className="absolute z-[9] top-[56px] left-1/2 -translate-x-1/2 grid gap-[6px] justify-items-center pointer-events-none"
        aria-live="polite"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className="px-[14px] py-2 rounded-[11px] bg-[#0f1824] border border-[rgba(150,178,220,0.28)] shadow-[0_14px_40px_-12px_#000] text-[12.5px]"
          >
            {t.text}
          </div>
        ))}
      </div>
    </main>
  );
};

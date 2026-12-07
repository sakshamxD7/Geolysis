import React, { useEffect, useMemo, useState } from 'react';
import * as d3Shape from 'd3-shape';
import { motion } from 'framer-motion';
import { useGeolysisStore } from '../store/useGeolysisStore';
import type { ParcelFeature, StatusCode } from '../types/geolysis';

const STATUS_LABELS: Record<StatusCode, string> = {
  G: 'Verified',
  Y: 'Minor conflict',
  R: 'Major conflict',
};

const PILL_CLS: Record<StatusCode, string> = {
  G: 'text-[#6fdc7c] border-[#6fdc7c]/40 bg-[#2e7d32]/[0.16]',
  Y: 'text-[#ffc857] border-[#ffc857]/40 bg-[#f9a825]/[0.13]',
  R: 'text-[#ff6b61] border-[#ff6b61]/45 bg-[#c62828]/[0.18]',
};

const DOT_BG: Record<StatusCode, string> = {
  G: 'bg-[#2e7d32]',
  Y: 'bg-[#f9a825]',
  R: 'bg-[#c62828]',
};

const StatusPill: React.FC<{ code: StatusCode; label?: string }> = ({ code, label }) => (
  <span
    className={`inline-flex items-center gap-[6px] h-[22px] pl-2 pr-[9px] rounded-full text-[11.5px] font-medium border whitespace-nowrap ${PILL_CLS[code]}`}
  >
    <i className={`w-2 h-2 rounded-full ${DOT_BG[code]}`} />
    {label ?? STATUS_LABELS[code]}
  </span>
);

function useCountUp(target: number, decimals = 0, duration = 850): string {
  const [val, setVal] = useState(target);
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setVal(target);
      return;
    }
    const startVal = val;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / duration);
      const e = 1 - Math.pow(1 - k, 3);
      setVal(startVal + (target - startVal) * e);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return val.toFixed(decimals);
}

const SourceOverlayMiniMap: React.FC<{
  feature: ParcelFeature;
  allFeatures: ParcelFeature[];
}> = ({ feature, allFeatures }) => {
  const p = feature.properties;
  const w = 320;
  const h = 170;
  const pad = 12;

  const otherIds = new Set(p.overlaps.map((o) => o.other_parcel_id));
  const neighborRings = allFeatures
    .filter((f) => otherIds.has(f.properties.parcel_id))
    .map((f) => f.properties.cadastral_geom.coordinates[0]);

  const cadRing = p.cadastral_geom.coordinates[0];
  const droRing = p.drone_geom?.coordinates[0] ?? null;
  const gnssPts = p.gnss_points.map((pt) => pt.coordinates);
  const munPt = p.municipal_pin?.coordinates ?? null;

  const allPts: number[][] = [
    ...cadRing,
    ...(droRing ?? []),
    ...neighborRings.flat(),
    ...gnssPts,
    ...(munPt ? [munPt] : []),
  ];

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of allPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  // Account for cosine latitude scaling so mini-map aspect is metric-faithful
  const cosLat = Math.cos((26.91 * Math.PI) / 180);
  const bw = (maxX - minX) * cosLat || 1e-5;
  const bh = maxY - minY || 1e-5;
  const scale = Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh);
  const ox = (w - bw * scale) / 2;
  const oy = (h - bh * scale) / 2;

  const proj = (pt: number[]): [number, number] => [
    ox + (pt[0] - minX) * cosLat * scale,
    h - (oy + (pt[1] - minY) * scale),
  ];
  const toPts = (ring: number[][]) => ring.map(proj).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  // Deviation vectors in mini-map
  const devLines: Array<{ x1: number; y1: number; x2: number; y2: number; major: boolean }> = [];
  if (droRing && p.metrics.hausdorff_m != null && p.metrics.hausdorff_m > 2.0) {
    const isMaj = p.metrics.hausdorff_m > 5.0;
    const droProj = droRing.slice(0, -1).map(proj);
    for (const cv of cadRing.slice(0, -1).map(proj)) {
      let best = droProj[0];
      let bd = Infinity;
      for (const dv of droProj) {
        const d = Math.hypot(dv[0] - cv[0], dv[1] - cv[1]);
        if (d < bd) {
          bd = d;
          best = dv;
        }
      }
      if (bd > 2.5 && best) {
        devLines.push({ x1: cv[0], y1: cv[1], x2: best[0], y2: best[1], major: isMaj });
      }
    }
  }

  return (
    <div className="border border-[rgba(150,178,220,0.13)] rounded-[12px] bg-[#03060a]/55 p-[6px] mb-[6px]">
      <svg className="w-full h-auto block" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Source geometries for ${p.parcel_id}`}>
        <defs>
          <pattern id="miniHatchR" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="4" height="4" fill="rgba(198,40,40,0.38)" />
            <line x1="0" y1="0" x2="0" y2="4" stroke="#ff6b61" strokeWidth="1.2" />
          </pattern>
        </defs>
        {neighborRings.map((nr, i) => (
          <polygon
            key={`nb-${i}`}
            points={toPts(nr)}
            fill="rgba(255,255,255,0.03)"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        ))}
        {p.overlaps.map((ov, i) => (
          <polygon
            key={`ov-${i}`}
            points={toPts(ov.geometry.coordinates[0])}
            fill="url(#miniHatchR)"
            stroke="#ff6b61"
            strokeWidth="1.2"
          />
        ))}
        {droRing && (
          <polygon
            points={toPts(droRing)}
            fill="rgba(67,217,197,0.12)"
            stroke="#43d9c5"
            strokeWidth="1.6"
          />
        )}
        <polygon
          points={toPts(cadRing)}
          fill="none"
          stroke="#7fa8ff"
          strokeWidth="1.6"
          strokeDasharray="5 3"
        />
        {devLines.map((ln, i) => (
          <line
            key={`dv-${i}`}
            x1={ln.x1}
            y1={ln.y1}
            x2={ln.x2}
            y2={ln.y2}
            stroke={ln.major ? '#ff6b61' : '#ffc857'}
            strokeWidth="1.4"
          />
        ))}
        {gnssPts.map((pt, i) => {
          const [x, y] = proj(pt);
          return (
            <path
              key={`gn-${i}`}
              d={`M${x} ${y - 4} L${x + 4} ${y} L${x} ${y + 4} L${x - 4} ${y} Z`}
              fill="#c9a7ff"
              stroke="#0a1019"
              strokeWidth="0.8"
            />
          );
        })}
        {munPt && (() => {
          const [mx, my] = proj(munPt);
          return <circle cx={mx} cy={my} r="4" fill="#f2f4f8" stroke="#0a1019" strokeWidth="1" />;
        })()}
      </svg>
    </div>
  );
};

const RegionOverview: React.FC = () => {
  const { summary, geojson, pipelineRunning, neutralMask, selectParcel } = useGeolysisStore();

  const isBlank = !summary || !geojson || (pipelineRunning && neutralMask);
  const totalDisp = useCountUp(isBlank ? 0 : summary.total_parcels, 0, 900);
  const greenPct = useCountUp(
    isBlank ? 0 : (summary.green_count / Math.max(1, summary.total_parcels)) * 100,
    1,
    900
  );
  const meanDisp = useCountUp(isBlank ? 0 : summary.mean_confidence, 2, 900);
  const msDisp = useCountUp(
    isBlank ? 0 : summary.engine_ms,
    !isBlank && summary.engine_ms < 10 ? 1 : 0,
    900
  );

  const colors = ['#2e7d32', '#f9a825', '#c62828'];
  // Use d3-shape pie() to compute normalized proportions cleanly (must precede early return)
  const gCnt = summary?.green_count ?? 0;
  const yCnt = summary?.yellow_count ?? 0;
  const rCnt = summary?.red_count ?? 0;
  const pieArcs = useMemo(
    () =>
      d3Shape
        .pie<number>()
        .sort(null)
        .value((d) => d)(isBlank ? [0, 0, 0] : [gCnt, yCnt, rCnt]),
    [isBlank, gCnt, yCnt, rCnt]
  );

  if (!summary || !geojson) return null;

  const issueKeys = Object.keys(summary.issue_counts).sort(
    (a, b) => summary.issue_counts[b] - summary.issue_counts[a]
  );
  const maxIssue = Math.max(1, ...issueKeys.map((k) => summary.issue_counts[k]));

  const priorityQueue = geojson.features
    .filter((f) => f.properties.status_code === 'R')
    .sort((a, b) => a.properties.confidence_score - b.properties.confidence_score)
    .slice(0, 7);

  return (
    <div>
      <div className="flex items-center gap-[10px] mb-[14px]">
        <div>
          <span className="eyebrow block">Parcel Insights</span>
          <h2 className="disp text-[24px] leading-[1.1] font-semibold mt-[2px]">Region overview</h2>
        </div>
      </div>

      {/* 2x2 KPIs */}
      <div className="grid grid-cols-2 gap-2 mb-4">
        <div className="p-[11px_12px] rounded-[12px] border border-[rgba(150,178,220,0.13)] bg-white/[0.02]">
          <small className="block text-[#93a4bc] text-[11px] mb-1">Parcels reconciled</small>
          <b className="disp text-[28px] leading-none font-semibold">{totalDisp}</b>
          <em className="block not-italic text-[#62738c] text-[11px] mt-1">4 source types</em>
        </div>
        <div className="p-[11px_12px] rounded-[12px] border border-[rgba(150,178,220,0.13)] bg-white/[0.02]">
          <small className="block text-[#93a4bc] text-[11px] mb-1">Verified (Green)</small>
          <b className="disp text-[28px] leading-none font-semibold">
            {greenPct}
            <u className="no-underline text-[15px] text-[#93a4bc] ml-[2px]">%</u>
          </b>
          <em className="block not-italic text-[#62738c] text-[11px] mt-1">
            {isBlank ? 0 : summary.green_count} of {summary.total_parcels} parcels
          </em>
        </div>
        <div className="p-[11px_12px] rounded-[12px] border border-[rgba(150,178,220,0.13)] bg-white/[0.02]">
          <small className="block text-[#93a4bc] text-[11px] mb-1">Mean confidence</small>
          <b className="disp text-[28px] leading-none font-semibold">{meanDisp}</b>
          <em className="block not-italic text-[#62738c] text-[11px] mt-1">0 to 1 scale</em>
        </div>
        <div className="p-[11px_12px] rounded-[12px] border border-[rgba(150,178,220,0.13)] bg-white/[0.02]">
          <small className="block text-[#93a4bc] text-[11px] mb-1">Engine time</small>
          <b className="disp text-[28px] leading-none font-semibold">
            {msDisp}
            <u className="no-underline text-[15px] text-[#93a4bc] ml-[2px]">ms</u>
          </b>
          <em className="block not-italic text-[#62738c] text-[11px] mt-1">whole region, one pass</em>
        </div>
      </div>

      {/* Donut (animated CSS stroke-dasharray sweep in sync with KPIs) */}
      <div className="flex items-center gap-4">
        {(() => {
          const C = 2 * Math.PI * 54;
          const totalAngle = 2 * Math.PI;
          const segs = pieArcs.map((arc, i) => {
            const frac = isBlank ? 0 : (arc.endAngle - arc.startAngle) / totalAngle || 0;
            const len = C * frac;
            const dash = Math.max(len - 1.5, 0);
            const gap = Math.max(0, C - dash);
            const curOff = -C * (arc.startAngle / totalAngle);
            return { stroke: colors[i], dash, gap, offset: curOff };
          });
          return (
            <svg className="w-[124px] h-[124px] flex-none" viewBox="0 0 140 140" role="img" aria-label="Parcel status distribution">
              <circle cx="70" cy="70" r="54" fill="none" stroke="rgba(150,178,220,0.1)" strokeWidth="14" />
              {segs.map((seg, i) => (
                <circle
                  key={i}
                  cx="70"
                  cy="70"
                  r="54"
                  fill="none"
                  stroke={seg.stroke}
                  strokeWidth="14"
                  transform="rotate(-90 70 70)"
                  style={{
                    strokeDasharray: `${seg.dash} ${seg.gap}`,
                    strokeDashoffset: seg.offset,
                    transition: 'stroke-dasharray 0.9s cubic-bezier(0.2, 0.8, 0.2, 1), stroke-dashoffset 0.9s cubic-bezier(0.2, 0.8, 0.2, 1)',
                  }}
                />
              ))}
              <text x="70" y="74" textAnchor="middle" fill="#e9eff8" className="disp text-[26px] font-semibold">
                {totalDisp}
              </text>
              <text
                x="70"
                y="91"
                textAnchor="middle"
                fill="#93a4bc"
                className="mono text-[9.5px] tracking-[0.1em]"
              >
                PARCELS
              </text>
            </svg>
          );
        })()}
        <ul className="list-none m-0 p-0 grid gap-2 flex-1">
          {[
            { label: 'Verified', color: '#2e7d32', count: summary.green_count },
            { label: 'Minor conflict', color: '#f9a825', count: summary.yellow_count },
            { label: 'Major conflict', color: '#c62828', count: summary.red_count },
          ].map((row) => (
            <li key={row.label} className="grid grid-cols-[10px_1fr_auto] gap-2 items-center text-[12.5px]">
              <i className="w-[10px] h-[10px] rounded-[3px]" style={{ background: row.color }} />
              <span className="text-[#e9eff8]">{row.label}</span>
              <b className="mono font-medium text-[13px]">{isBlank ? 0 : row.count}</b>
            </li>
          ))}
        </ul>
      </div>

      {/* Conflicts by type */}
      <div className="eyebrow flex justify-between items-baseline mt-[18px] mb-[10px]">
        <span>Conflicts by type</span>
        <small className="font-body normal-case tracking-normal text-[11px] text-[#62738c]">
          {isBlank ? 0 : summary.total_conflicts} flagged
        </small>
      </div>
      <div>
        {issueKeys.length ? (
          issueKeys.map((k) => (
            <div key={k} className="grid grid-cols-[158px_1fr_24px] gap-2 items-center mb-[7px] text-[11.5px] text-[#93a4bc]">
              <span className="whitespace-nowrap">{k}</span>
              <div className="h-[6px] rounded-[6px] bg-[rgba(150,178,220,0.12)] overflow-hidden">
                <i
                  className="block h-full rounded-[6px] transition-[width] duration-700"
                  style={{
                    width: isBlank ? '0%' : `${(summary.issue_counts[k] / maxIssue) * 100}%`,
                    background: 'linear-gradient(90deg, var(--accent), var(--src-drone))',
                  }}
                />
              </div>
              <b className="mono font-medium text-[12px] text-[#e9eff8] text-right">
                {isBlank ? 0 : summary.issue_counts[k]}
              </b>
            </div>
          ))
        ) : (
          <p className="text-[#93a4bc] text-[12.5px]">No conflicts flagged.</p>
        )}
      </div>

      {/* Priority Review Queue */}
      <div className="eyebrow flex justify-between items-baseline mt-[18px] mb-[10px]">
        <span>Priority review queue</span>
        <small className="font-body normal-case tracking-normal text-[11px] text-[#62738c]">
          Red parcels, lowest score first
        </small>
      </div>
      <ol className="list-none m-0 p-0 grid gap-1">
        {priorityQueue.length ? (
          priorityQueue.map((f) => {
            const p = f.properties;
            return (
              <li key={p.parcel_id}>
                <button
                  type="button"
                  onClick={() => void selectParcel(p.parcel_id, { fly: true })}
                  className="w-full grid grid-cols-[70px_1fr_auto] gap-2 items-center px-[9px] py-2 rounded-[10px] border border-transparent bg-white/[0.025] text-left hover:border-[rgba(150,178,220,0.28)] hover:bg-[#7fa8ff]/10 transition"
                >
                  <span className="mono font-medium text-[12px] text-[#e9eff8]">{p.parcel_id}</span>
                  <span className="text-[#93a4bc] text-[12px] truncate">{p.primary_issue ?? 'Low score'}</span>
                  <span className="mono font-medium text-[12px] text-[#ff6b61]">{p.confidence_score.toFixed(2)}</span>
                </button>
              </li>
            );
          })
        ) : (
          <li className="text-[#93a4bc] py-[10px] text-[12.5px]">
            No Red parcels. Every parcel is Verified or has a minor conflict.
          </li>
        )}
      </ol>
    </div>
  );
};

const ParcelDetail: React.FC<{ feature: ParcelFeature }> = ({ feature }) => {
  const {
    geojson,
    tuning,
    parcelHistories,
    queuedIds,
    selectParcel,
    queueParcel,
    addToast,
  } = useGeolysisStore();
  const p = feature.properties;
  const m = p.metrics;
  const pt = p.parts;
  const nf = (v: number) => Math.round(v).toLocaleString('en-IN');

  const scoreDisp = useCountUp(p.confidence_score, 2, 850);
  const strokeDashoffset = 314.16 * (1 - p.confidence_score);
  const ringStroke = p.status_code === 'G' ? '#6fdc7c' : p.status_code === 'Y' ? '#ffc857' : '#ff6b61';
  const issueTextClr =
    p.status_code === 'G' ? 'text-[#6fdc7c]' : p.status_code === 'Y' ? 'text-[#ffc857]' : 'text-[#ff6b61]';

  const ha = (m.area_harmonized_m2 / 10000).toFixed(3);
  const hist = parcelHistories[p.parcel_id] ?? [];
  const isQueued = Boolean(queuedIds[p.parcel_id]);

  const bars = [
    { label: 'Geometry', weight: `×${pt.w1.toFixed(2)}`, val: pt.geometric, pen: false },
    { label: 'Attributes', weight: `×${pt.w2.toFixed(2)}`, val: pt.attribute, pen: false },
    { label: `Sources ${pt.source_count}/4`, weight: `×${pt.w3.toFixed(2)}`, val: pt.source, pen: false },
    { label: 'Penalty', weight: '−', val: Math.min(pt.penalty, 1), pen: true },
  ];

  const srcs = [
    { label: 'Cadastral', color: '#7fa8ff', present: p.sources.includes('Cadastral') },
    { label: 'Drone', color: '#43d9c5', present: p.sources.includes('Drone') },
    { label: 'GNSS', color: '#c9a7ff', present: p.sources.includes('GNSS') },
    { label: 'Municipal', color: '#f2f4f8', present: p.sources.includes('Municipal') },
  ];

  return (
    <motion.div
      key={p.parcel_id}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <div className="flex items-center gap-[10px] mb-[14px]">
        <button
          type="button"
          onClick={() => void selectParcel(null)}
          aria-label="Back to overview"
          className="w-8 h-8 rounded-[9px] border border-[rgba(150,178,220,0.28)] bg-transparent text-[15px] hover:bg-[#7fa8ff]/15 transition"
        >
          &larr;
        </button>
        <div>
          <span className="eyebrow block">Parcel · Block {p.block}</span>
          <h2 className="mono text-[22px] leading-[1.1] font-semibold mt-[2px]">{p.parcel_id}</h2>
        </div>
        <div className="ml-auto">
          <StatusPill code={p.status_code} />
        </div>
      </div>

      {/* Confidence ring + Sub-score bars */}
      <div className="grid grid-cols-[116px_1fr] gap-[14px] items-center mb-[14px]">
        <div className="relative w-[116px] h-[116px]">
          <svg className="w-[116px] h-[116px]" viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(150,178,220,0.12)" strokeWidth="9" />
            <circle
              cx="60"
              cy="60"
              r="50"
              fill="none"
              stroke={ringStroke}
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray="314.16"
              strokeDashoffset={strokeDashoffset}
              transform="rotate(-90 60 60)"
              style={{ transition: 'stroke-dashoffset 0.9s cubic-bezier(0.2, 0.8, 0.2, 1)' }}
            />
          </svg>
          <b className="disp absolute inset-0 grid place-items-center text-[28px] font-semibold">{scoreDisp}</b>
        </div>
        <div className="grid gap-[9px]">
          {bars.map((b) => (
            <div key={b.label}>
              <label className="flex justify-between gap-2 text-[11.5px] text-[#93a4bc] mb-[3px] whitespace-nowrap">
                <span>{b.label}</span>
                <b className="mono font-medium text-[#e9eff8]">
                  {b.weight} &middot; {b.val.toFixed(2)}
                </b>
              </label>
              <div className="h-[5px] rounded-[5px] bg-[rgba(150,178,220,0.12)] overflow-hidden">
                <i
                  className="block h-full rounded-[5px] transition-[width] duration-700"
                  style={{
                    width: `${Math.max(0, Math.min(1, b.val)) * 100}%`,
                    background: b.pen ? 'var(--red-hi)' : 'var(--accent)',
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Source-overlay mini map */}
      {geojson && <SourceOverlayMiniMap feature={feature} allFeatures={geojson.features} />}
      <div className="flex gap-3 flex-wrap text-[11px] text-[#93a4bc] mx-[2px] mb-[14px]">
        <span>
          <i className="inline-block w-[9px] h-[9px] rounded-[2px] mr-[5px] align-[-1px] bg-[#7fa8ff]" />
          Cadastral
        </span>
        <span>
          <i className="inline-block w-[9px] h-[9px] rounded-[2px] mr-[5px] align-[-1px] bg-[#43d9c5]" />
          Drone
        </span>
        <span>
          <i className="inline-block w-[9px] h-[9px] rounded-[2px] mr-[5px] align-[-1px] bg-[#c9a7ff]" />
          GNSS
        </span>
        <span>
          <i className="inline-block w-[9px] h-[9px] rounded-[2px] mr-[5px] align-[-1px] bg-[#f2f4f8]" />
          Municipal
        </span>
      </div>

      {/* Primary issue & recommended action */}
      <div className="border border-[rgba(150,178,220,0.13)] rounded-[12px] p-3 mb-3 bg-white/[0.02]">
        <h4 className="eyebrow mb-[6px]">Primary issue</h4>
        <p className={`disp text-[17px] font-semibold mb-1 ${issueTextClr}`}>{p.primary_issue ?? 'None'}</p>
        {p.conflicts.length > 0 && (
          <p className="text-[#93a4bc] leading-[1.5] mb-[6px]">
            {p.conflicts.map((c) => c.detail).join(' · ')}
          </p>
        )}
        <h4 className="eyebrow mt-[10px] mb-[6px]">Recommended action</h4>
        <p className="text-[#93a4bc] leading-[1.5] m-0">{p.recommended_action}</p>
      </div>

      {/* Metrics comparison table */}
      <div className="border border-[rgba(150,178,220,0.13)] rounded-[12px] p-3 mb-3 bg-white/[0.02]">
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="mono text-[10.5px] tracking-[0.06em] uppercase text-[#62738c]">
              <th className="text-left pb-[6px] font-medium">Measure</th>
              <th className="text-right pb-[6px] font-medium">Cadastral</th>
              <th className="text-right pb-[6px] font-medium">Drone</th>
              <th className="text-right pb-[6px] font-medium">Municipal</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-[#93a4bc]">Area (m²)</td>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono">
                {nf(m.area_cadastral_m2)}
              </td>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono">
                {m.area_drone_m2 == null ? <span className="text-[#62738c]">n/a</span> : nf(m.area_drone_m2)}
              </td>
              <td
                className={`py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono ${
                  m.area_diff_pct != null && m.area_diff_pct > tuning.area_minor_pct ? 'text-[#ffc857]' : ''
                }`}
              >
                {m.area_municipal_m2 == null ? <span className="text-[#62738c]">n/a</span> : nf(m.area_municipal_m2)}
              </td>
            </tr>
            <tr>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-[#93a4bc]">Perimeter (m)</td>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono">
                {m.perim_cadastral_m.toFixed(1)}
              </td>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono">
                {m.perim_drone_m == null ? <span className="text-[#62738c]">n/a</span> : m.perim_drone_m.toFixed(1)}
              </td>
              <td className="py-[5px] border-t border-[rgba(150,178,220,0.13)] text-right mono text-[#62738c]">n/a</td>
            </tr>
          </tbody>
        </table>

        <div className="grid grid-cols-4 gap-[6px] mt-[10px]">
          <div className="border border-[rgba(150,178,220,0.13)] rounded-[9px] p-[6px_7px]">
            <small className="block text-[#62738c] text-[10px]">IoU</small>
            <b className="mono font-medium text-[12.5px]">{m.iou == null ? 'n/a' : m.iou.toFixed(2)}</b>
          </div>
          <div className="border border-[rgba(150,178,220,0.13)] rounded-[9px] p-[6px_7px]">
            <small className="block text-[#62738c] text-[10px]">Hausdorff</small>
            <b
              className="mono font-medium text-[12.5px]"
              style={{
                color: m.hausdorff_m != null && m.hausdorff_m > tuning.deviation_minor_m ? 'var(--yellow-hi)' : undefined,
              }}
            >
              {m.hausdorff_m == null ? 'n/a' : `${m.hausdorff_m.toFixed(1)} m`}
            </b>
          </div>
          <div className="border border-[rgba(150,178,220,0.13)] rounded-[9px] p-[6px_7px]">
            <small className="block text-[#62738c] text-[10px]">Centroid Δ</small>
            <b className="mono font-medium text-[12.5px]">
              {m.centroid_offset_m == null ? 'n/a' : `${m.centroid_offset_m.toFixed(1)} m`}
            </b>
          </div>
          <div className="border border-[rgba(150,178,220,0.13)] rounded-[9px] p-[6px_7px]">
            <small className="block text-[#62738c] text-[10px]">GNSS fit</small>
            <b className="mono font-medium text-[12.5px]">
              {m.gnss_fit_m == null ? 'n/a' : `${m.gnss_fit_m.toFixed(1)} m`}
            </b>
          </div>
        </div>
      </div>

      {/* Source chips */}
      <div className="flex gap-[6px] flex-wrap mb-3">
        {srcs.map((s) => (
          <span
            key={s.label}
            className={`inline-flex items-center gap-[6px] h-6 px-[10px] rounded-full border border-[rgba(150,178,220,0.28)] text-[11.5px] ${
              s.present ? '' : 'opacity-40 border-dashed'
            }`}
          >
            <i className="w-2 h-2 rounded-full" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>

      {/* Attribute key-values */}
      <dl className="grid grid-cols-[96px_1fr] gap-y-[6px] gap-x-[10px] text-[12.5px] mb-[14px]">
        <dt className="text-[#62738c]">Surveyed area</dt>
        <dd className="m-0 mono">
          {nf(m.area_harmonized_m2)} m² · {ha} ha
        </dd>
        <dt className="text-[#62738c]">Cadastral name</dt>
        <dd className="m-0">{p.owner}</dd>
        <dt className="text-[#62738c]">Municipal name</dt>
        <dd className={`m-0 ${m.owner_similarity != null && m.owner_similarity < 0.5 ? 'text-[#ffc857]' : ''}`}>
          {p.municipal_owner ?? 'No record'}
        </dd>
        <dt className="text-[#62738c]">Survey no.</dt>
        <dd className="m-0 mono">
          {p.parcel_id}
          {m.id_mismatch && <span className="text-[#ffc857]"> (municipal cites {m.id_mismatch})</span>}
        </dd>
        <dt className="text-[#62738c]">ULPIN-ready</dt>
        <dd className="m-0 mono text-[11.5px] text-[#93a4bc]">{p.ulpin_ready_id}</dd>
        <dt className="text-[#62738c]">Address</dt>
        <dd className="m-0">{p.municipal_address ?? 'Not available'}</dd>
      </dl>

      {/* History */}
      {hist.length > 0 && (
        <>
          <div className="eyebrow mb-2">History</div>
          <ol className="list-none m-0 mb-[14px] pl-[14px] border-l border-[rgba(150,178,220,0.28)] grid gap-[10px]">
            {hist.slice(0, 4).map((h) => (
              <li key={h.id} className="relative text-[12px] text-[#93a4bc]">
                <span className="absolute left-[-18.5px] top-[5px] w-[7px] h-[7px] rounded-full bg-[#7fa8ff]" />
                <b className="text-[#e9eff8] font-medium mono">
                  {new Date(h.recorded_at).toLocaleTimeString('en-IN', { hour12: false })}
                </b>{' '}
                <StatusPill code={h.status_code} /> {h.confidence_score.toFixed(2)}
                <br />
                {h.trigger}
              </li>
            ))}
          </ol>
        </>
      )}

      {/* Action buttons */}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={isQueued}
          onClick={() => void queueParcel(p.parcel_id)}
          className="h-[36px] px-[14px] rounded-[11px] border border-[rgba(150,178,220,0.28)] bg-[#7fa8ff]/[0.08] hover:bg-[#7fa8ff]/[0.18] font-medium transition disabled:opacity-50"
        >
          {isQueued ? 'Queued for re-survey' : 'Queue for field re-survey'}
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(p.parcel_id);
              addToast(`Copied ${p.parcel_id}`);
            } catch {
              addToast(`Parcel ID: ${p.parcel_id}`);
            }
          }}
          className="h-[36px] px-[14px] rounded-[11px] border border-[rgba(150,178,220,0.28)] bg-transparent hover:bg-[#7fa8ff]/15 font-medium transition"
        >
          Copy ID
        </button>
      </div>
    </motion.div>
  );
};

export const InsightsPanel: React.FC = () => {
  const { geojson, selectedId } = useGeolysisStore();
  const selectedFeature =
    selectedId && geojson ? geojson.features.find((f) => f.properties.parcel_id === selectedId) ?? null : null;

  return (
    <aside
      id="insights"
      className="glass scroll-thin p-4"
      style={{ gridArea: 'insights' }}
    >
      {selectedFeature ? <ParcelDetail feature={selectedFeature} /> : <RegionOverview />}
    </aside>
  );
};

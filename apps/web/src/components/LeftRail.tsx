import React from 'react';
import { PIPELINE_STAGES, useGeolysisStore } from '../store/useGeolysisStore';
import { DEFAULT_TUNING } from '../lib/scoring';
import type { LayerVisibility, TuningConfig } from '../types/geolysis';

interface LayerItem {
  key: keyof LayerVisibility;
  label: string;
  color: string;
  countText?: string;
}

export const LeftRail: React.FC = () => {
  const {
    summary,
    runNumber,
    stageStates,
    stageDetails,
    layers,
    toggleLayer,
    tuning,
    previewDirty,
    updateTuning,
    resetTuning,
  } = useGeolysisStore();

  const nf = (n: number) => Math.round(n).toLocaleString('en-IN');

  const layerItems: LayerItem[] = [
    { key: 'ortho', label: 'Drone orthomosaic', color: '#8a8460' },
    {
      key: 'parcels',
      label: 'Parcel status',
      color: '#6fdc7c',
      countText: summary ? nf(summary.total_parcels) : '',
    },
    {
      key: 'conf',
      label: 'Conflict markers',
      color: '#ff6b61',
      countText: summary ? `${summary.overlap_count} ov.` : '',
    },
    {
      key: 'cad',
      label: 'Cadastral boundaries',
      color: 'var(--src-cadastral)',
      countText: summary ? nf(summary.cadastral_count) : '',
    },
    {
      key: 'dro',
      label: 'Drone boundaries',
      color: 'var(--src-drone)',
      countText: summary ? nf(summary.drone_count) : '',
    },
    {
      key: 'gnss',
      label: 'GNSS survey points',
      color: 'var(--src-gnss)',
      countText: summary ? nf(summary.gnss_count) : '',
    },
    {
      key: 'mun',
      label: 'Municipal records',
      color: 'var(--src-municipal)',
      countText: summary ? nf(summary.municipal_count) : '',
    },
  ];

  const sliders: Array<{
    key: keyof TuningConfig;
    label: string;
    min: number;
    max: number;
    step: number;
    fmt: (v: number) => string;
  }> = [
    { key: 'w1', label: 'Geometric weight w1', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'w2', label: 'Attribute weight w2', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'w3', label: 'Source weight w3', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'green', label: 'Green threshold', min: 0.5, max: 1, step: 0.01, fmt: (v) => `≥ ${v.toFixed(2)}` },
    { key: 'red', label: 'Red threshold', min: 0.1, max: 0.8, step: 0.01, fmt: (v) => `< ${v.toFixed(2)}` },
    { key: 'deviation_minor_m', label: 'Deviation tolerance', min: 0.5, max: 5, step: 0.1, fmt: (v) => `${v.toFixed(1)} m` },
    { key: 'area_minor_pct', label: 'Area tolerance', min: 1, max: 15, step: 0.5, fmt: (v) => `${v.toFixed(1)} %` },
  ];

  const ws = tuning.w1 + tuning.w2 + tuning.w3 || 1;
  const effWeights = `weights ${(tuning.w1 / ws).toFixed(2)} / ${(tuning.w2 / ws).toFixed(2)} / ${(tuning.w3 / ws).toFixed(2)}`;

  return (
    <aside
      id="rail"
      className="glass scroll-thin p-[14px]"
      style={{ gridArea: 'rail' }}
    >
      {/* Pipeline */}
      <section className="pb-4 mb-4 border-b border-[rgba(150,178,220,0.13)]">
        <h3 className="eyebrow flex justify-between items-center mb-[11px]">
          <span>Pipeline</span>
          <span className="mono text-[#62738c]">run #{runNumber}</span>
        </h3>
        <ol className="grid gap-[2px] list-none m-0 p-0">
          {PIPELINE_STAGES.map((st, idx) => {
            const state = stageStates[idx] ?? 'done';
            return (
              <li
                key={st.title}
                className={`grid grid-cols-[26px_1fr_18px] gap-[9px] items-center px-[6px] py-[7px] rounded-[10px] transition-colors duration-300 ${
                  state === 'run' ? 'bg-[#7fa8ff]/[0.12]' : ''
                }`}
              >
                <i
                  className={`mono not-italic text-[11px] font-medium w-[26px] h-[26px] rounded-[8px] border grid place-items-center transition-all duration-300 ${
                    state === 'run'
                      ? 'text-[#07101f] bg-[#7fa8ff] border-[#7fa8ff]'
                      : state === 'done'
                        ? 'text-[#a9c4ff] border-[#7fa8ff]/45'
                        : 'text-[#62738c] border-[rgba(150,178,220,0.13)]'
                  }`}
                >
                  0{idx + 1}
                </i>
                <div className="min-w-0">
                  <b className="font-medium block text-[13px] leading-tight text-[#e9eff8]">{st.title}</b>
                  <small className="block text-[#93a4bc] text-[11px] leading-[1.3] mt-[1px]">
                    {stageDetails[idx] ?? st.defaultDesc}
                  </small>
                </div>
                {state === 'run' ? (
                  <span className="spinner-ring" />
                ) : (
                  <span
                    className={`w-[14px] h-[14px] rounded-full border-[1.5px] transition-all duration-300 ${
                      state === 'done'
                        ? 'bg-[#7fa8ff] border-[#7fa8ff] shadow-[inset_0_0_0_3px_#0d1520]'
                        : 'border-[rgba(150,178,220,0.28)]'
                    }`}
                  />
                )}
              </li>
            );
          })}
        </ol>
      </section>

      {/* Layers */}
      <section className="pb-4 mb-4 border-b border-[rgba(150,178,220,0.13)]">
        <h3 className="eyebrow mb-[11px]">Layers</h3>
        <div>
          {layerItems.map((item) => {
            const checked = layers[item.key];
            return (
              <label
                key={item.key}
                className="flex items-center gap-[10px] py-[5px] px-[2px] cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => toggleLayer(item.key, e.target.checked)}
                  className="sr-only"
                />
                <span
                  className={`w-[30px] h-[17px] rounded-full relative flex-none transition-colors duration-200 ${
                    checked ? 'bg-[#7fa8ff]' : 'bg-[rgba(150,178,220,0.18)]'
                  }`}
                >
                  <span
                    className={`absolute left-[2px] top-[2px] w-[13px] h-[13px] rounded-full transition-transform duration-200 ${
                      checked ? 'translate-x-[13px] bg-[#07101f]' : 'bg-[#cfd9ea]'
                    }`}
                  />
                </span>
                <i className="w-[10px] h-[10px] rounded-[3px] flex-none" style={{ background: item.color }} />
                <span className="flex-1 text-[13px] text-[#e9eff8]">{item.label}</span>
                {item.countText && <span className="mono text-[11px] text-[#62738c]">{item.countText}</span>}
              </label>
            );
          })}
        </div>
      </section>

      {/* Engine Tuning */}
      <details open className="pb-4 mb-4 border-b border-[rgba(150,178,220,0.13)]">
        <summary className="list-none cursor-pointer mb-[11px]">
          <h3 className="eyebrow flex justify-between items-center">
            <span>Engine tuning</span>
            {previewDirty && (
              <span className="mono text-[10px] tracking-[0.06em] uppercase text-[#ffc857] border border-[#ffc857]/40 rounded-full px-[7px] py-[1px]">
                Preview
              </span>
            )}
          </h3>
        </summary>
        <div>
          {sliders.map((sl) => (
            <div key={sl.key} className="mb-[11px]">
              <label
                htmlFor={`tune-${sl.key}`}
                className="flex justify-between text-[#93a4bc] text-[12px] mb-[3px]"
              >
                <span>{sl.label}</span>
                <output className="mono font-medium text-[#e9eff8]">{sl.fmt(tuning[sl.key])}</output>
              </label>
              <input
                id={`tune-${sl.key}`}
                type="range"
                className="geo-range"
                min={sl.min}
                max={sl.max}
                step={sl.step}
                value={tuning[sl.key]}
                onChange={(e) => void updateTuning({ [sl.key]: parseFloat(e.target.value) })}
              />
            </div>
          ))}
        </div>
        <div className="flex justify-between items-center text-[#62738c] text-[11px] gap-2">
          <span className="mono">{effWeights}</span>
          <button
            type="button"
            onClick={() => void resetTuning()}
            disabled={!previewDirty && tuning.w1 === DEFAULT_TUNING.w1}
            className="text-[#a9c4ff] underline underline-offset-[3px] text-[11px] hover:text-[#e9eff8] disabled:opacity-50"
          >
            Reset to PRD defaults
          </button>
        </div>
      </details>

      <p className="text-[#62738c] text-[11px] leading-[1.5] m-0">
        Synthetic village block data reconciled via Shapely 2, pyproj (EPSG:32643 / 4326), and weighted PRD §11
        confidence scoring. Sliders run live non-persistent previews.
      </p>
    </aside>
  );
};

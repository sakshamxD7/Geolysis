import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useGeolysisStore } from '../store/useGeolysisStore';
import type { StatusCode } from '../types/geolysis';

const STATUS_DOT: Record<StatusCode, string> = {
  G: 'bg-[#2e7d32]',
  Y: 'bg-[#f9a825]',
  R: 'bg-[#c62828]',
};

const STATUS_RING: Record<StatusCode, string> = {
  G: 'border-[#6fdc7c]/40 bg-[#2e7d32]/20',
  Y: 'border-[#ffc857]/40 bg-[#f9a825]/15',
  R: 'border-[#ff6b61]/45 bg-[#c62828]/20',
};

export const Header: React.FC = () => {
  const {
    geojson,
    demoMode,
    pipelineRunning,
    batchNo,
    syncPulse,
    selectParcel,
    runReconciliation,
    applyNextBatch,
    startTour,
  } = useGeolysisStore();

  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const normalized = query.trim().toLowerCase().replace(/^kh-?/, '');
  const matches =
    normalized && geojson
      ? geojson.features
          .filter((f) => f.properties.parcel_id.toLowerCase().replace('kh-', '').includes(normalized))
          .slice(0, 7)
      : [];

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const choose = (pid: string) => {
    void selectParcel(pid, { fly: true });
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  return (
    <header
      id="top"
      className="glass flex items-center gap-3 px-[14px] py-[10px]"
      style={{ gridArea: 'top' }}
    >
      {/* Brand mark & wordmark */}
      <div className="flex items-center gap-[11px] min-w-[215px]">
        <svg className="w-[34px] h-[34px] flex-none" viewBox="0 0 32 32" aria-hidden="true">
          <path
            d="M5 10 L17 4 L28 11 L25 25 L9 27 Z"
            fill="rgba(127,168,255,.14)"
            stroke="#7fa8ff"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M11 16.5 L15 20.5 L22 12.5"
            fill="none"
            stroke="#e9eff8"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="5" cy="10" r="1.8" fill="#43d9c5" />
          <circle cx="17" cy="4" r="1.8" fill="#43d9c5" />
          <circle cx="28" cy="11" r="1.8" fill="#43d9c5" />
          <circle cx="25" cy="25" r="1.8" fill="#43d9c5" />
          <circle cx="9" cy="27" r="1.8" fill="#43d9c5" />
        </svg>
        <div>
          <b className="disp block text-[21px] leading-none font-semibold">Geolysis</b>
          <span className="mono block text-[9.5px] leading-none tracking-[0.14em] uppercase text-[#93a4bc] mt-[5px]">
            Intelligence. Validation. Trust.
          </span>
        </div>
      </div>

      {/* Region chip */}
      <div className="region-chip flex items-center gap-2 text-[#93a4bc] text-[12px] whitespace-nowrap">
        <span className="livedot" />
        <span>Sample village block, Jaipur district</span>
        <em className="not-italic mono text-[10px] tracking-[0.06em] uppercase text-[#a9c4ff] border border-[rgba(150,178,220,0.28)] rounded-full px-2 py-[2px]">
          Synthetic data
        </em>
        {demoMode && (
          <em className="not-italic mono text-[10px] tracking-[0.06em] uppercase text-[#ffc857] border border-[#ffc857]/40 bg-[#f9a825]/10 rounded-full px-2 py-[2px]">
            Demo mode
          </em>
        )}
      </div>

      {/* Parcel ID Search */}
      <div className="relative flex-1 min-w-[180px] max-w-[420px] ml-auto">
        <Search className="w-4 h-4 text-[#93a4bc] absolute left-3 top-[11px] pointer-events-none" />
        <input
          ref={inputRef}
          id="q"
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => query.trim() && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 140)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, Math.min(matches.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
            } else if (e.key === 'Enter' && matches[activeIdx]) {
              choose(matches[activeIdx].properties.parcel_id);
            } else if (e.key === 'Escape') {
              setOpen(false);
              inputRef.current?.blur();
            }
          }}
          placeholder="Search Parcel ID (KH-0142)"
          autoComplete="off"
          spellCheck={false}
          aria-label="Search parcel ID"
          className="w-full h-[38px] pl-[38px] pr-[40px] rounded-[11px] border border-[rgba(150,178,220,0.28)] bg-[#05090f]/60 text-[#e9eff8] placeholder:text-[#62738c] outline-none focus:border-[#7fa8ff] focus:shadow-[0_0_0_3px_rgba(127,168,255,0.16)]"
        />
        <kbd className="mono absolute right-[10px] top-[9px] text-[11px] text-[#93a4bc] border border-[rgba(150,178,220,0.28)] rounded-[6px] px-[6px] py-[1px] pointer-events-none">
          /
        </kbd>

        {open && query.trim() && (
          <div
            id="sugg"
            className="absolute left-0 right-0 top-[44px] z-30 p-[6px] rounded-[12px] bg-[#0d1520] border border-[rgba(150,178,220,0.28)] shadow-[0_24px_50px_-10px_#000]"
          >
            {matches.length ? (
              matches.map((m, idx) => {
                const p = m.properties;
                return (
                  <button
                    key={p.parcel_id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(p.parcel_id);
                    }}
                    className={`flex w-full items-center gap-[10px] rounded-[8px] px-[9px] py-[7px] text-left transition-colors ${
                      idx === activeIdx ? 'bg-[#7fa8ff]/15' : 'hover:bg-[#7fa8ff]/12'
                    }`}
                  >
                    <span
                      className={`inline-flex items-center justify-center w-5 h-5 rounded-full border ${STATUS_RING[p.status_code]}`}
                    >
                      <i className={`w-2 h-2 rounded-full ${STATUS_DOT[p.status_code]}`} />
                    </span>
                    <b className="mono font-medium text-[#e9eff8]">{p.parcel_id}</b>
                    <span className="text-[11.5px] text-[#62738c] truncate">{p.primary_issue ?? 'Verified'}</span>
                    <span className="mono text-[#93a4bc] ml-auto">{p.confidence_score.toFixed(2)}</span>
                  </button>
                );
              })
            ) : (
              <div className="p-[9px] text-[#93a4bc] text-[12.5px]">
                No parcel matches &ldquo;{query.trim()}&rdquo;. IDs look like KH-0142.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Action buttons */}
      <div className="flex gap-2">
        <button
          id="btnTour"
          type="button"
          disabled={pipelineRunning}
          onClick={startTour}
          className="h-[38px] px-[14px] rounded-[11px] border border-[rgba(150,178,220,0.28)] bg-transparent hover:bg-[#7fa8ff]/15 hover:-translate-y-[1px] font-medium whitespace-nowrap transition disabled:opacity-50 disabled:pointer-events-none"
        >
          Guided tour
        </button>

        <button
          id="btnSync"
          type="button"
          disabled={pipelineRunning || batchNo >= 3}
          onClick={() => void applyNextBatch()}
          title={
            batchNo === 0
              ? 'Field re-survey batch 1: Orthomosaic re-georeferenced with GNSS control'
              : batchNo === 1
                ? 'Municipal register update: Area and survey number corrections'
                : batchNo === 2
                  ? 'Boundary re-survey batch 2: Three encroachments corrected on the cadastral sheet'
                  : 'All 3 updates ingested'
          }
          className={`h-[38px] px-[14px] rounded-[11px] border border-[rgba(150,178,220,0.28)] bg-[#7fa8ff]/[0.08] hover:bg-[#7fa8ff]/[0.18] hover:-translate-y-[1px] font-medium whitespace-nowrap transition disabled:opacity-50 disabled:pointer-events-none ${
            syncPulse && batchNo < 3 ? 'btn-pulse' : ''
          }`}
        >
          {batchNo >= 3 ? 'All updates ingested' : `Ingest update ${batchNo + 1} of 3`}
        </button>

        <button
          id="btnRun"
          type="button"
          disabled={pipelineRunning}
          onClick={() => void runReconciliation()}
          className="h-[38px] px-[14px] rounded-[11px] border border-[#a9c4ff] text-[#07101f] font-semibold whitespace-nowrap transition hover:-translate-y-[1px] disabled:opacity-50 disabled:pointer-events-none"
          style={{
            background: 'linear-gradient(180deg, #9cbfff, #6b95f2)',
            boxShadow: '0 8px 28px -8px rgba(127, 168, 255, 0.7)',
          }}
        >
          Run reconciliation
        </button>
      </div>
    </header>
  );
};

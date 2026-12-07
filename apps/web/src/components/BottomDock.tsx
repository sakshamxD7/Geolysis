import React, { useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import { useGeolysisStore } from '../store/useGeolysisStore';
import type { DockTab, ParcelProperties, StatusCode, StatusFilter } from '../types/geolysis';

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

const BAR_BG: Record<StatusCode, string> = {
  G: 'bg-[#2e7d32]',
  Y: 'bg-[#f9a825]',
  R: 'bg-[#c62828]',
};

const colHelper = createColumnHelper<ParcelProperties>();

export const BottomDock: React.FC = () => {
  const {
    geojson,
    summary,
    conflictsLog,
    auditLog,
    selectedId,
    dockTab,
    statusFilter,
    dockCollapsed,
    setDockTab,
    setStatusFilter,
    toggleDock,
    selectParcel,
  } = useGeolysisStore();

  const [sorting, setSorting] = useState<SortingState>([{ id: 'confidence_score', desc: false }]);

  const tableData = useMemo(() => {
    if (!geojson) return [];
    const list = geojson.features.map((f) => f.properties);
    return statusFilter === 'all' ? list : list.filter((p) => p.status_code === statusFilter);
  }, [geojson, statusFilter]);

  const columns = useMemo(
    () => [
      colHelper.accessor('parcel_id', {
        header: 'Parcel ID',
        cell: (info) => <span className="mono font-medium text-[#e9eff8]">{info.getValue()}</span>,
      }),
      colHelper.accessor('area_m2', {
        header: 'Area (m²)',
        meta: { numeric: true },
        cell: (info) => (
          <span className="mono text-[#e9eff8]">{Math.round(info.getValue()).toLocaleString('en-IN')}</span>
        ),
      }),
      colHelper.accessor('confidence_score', {
        header: 'Confidence',
        cell: (info) => {
          const row = info.row.original;
          const val = info.getValue();
          return (
            <span className="inline-flex items-center">
              <span className="inline-block w-[56px] h-[5px] rounded-[5px] bg-[rgba(150,178,220,0.16)] mr-2 overflow-hidden">
                <i className={`block h-full rounded-[5px] ${BAR_BG[row.status_code]}`} style={{ width: `${val * 100}%` }} />
              </span>
              <span className="mono">{val.toFixed(2)}</span>
            </span>
          );
        },
      }),
      colHelper.accessor('status_code', {
        header: 'Status',
        cell: (info) => {
          const code = info.getValue();
          return (
            <span
              className={`inline-flex items-center gap-[6px] h-[22px] pl-2 pr-[9px] rounded-full text-[11.5px] font-medium border whitespace-nowrap ${PILL_CLS[code]}`}
            >
              <i className={`w-2 h-2 rounded-full ${BAR_BG[code]}`} />
              {STATUS_LABELS[code]}
            </span>
          );
        },
      }),
      colHelper.accessor('primary_issue', {
        header: 'Primary issue',
        cell: (info) => info.getValue() ?? <span className="text-[#62738c]">None</span>,
      }),
    ],
    []
  );

  const table = useReactTable({
    data: tableData,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const sortedConflicts = useMemo(
    () =>
      conflictsLog
        .slice()
        .sort(
          (a, b) =>
            Number(a.resolved) - Number(b.resolved) ||
            (a.severity === 'major' ? 0 : 1) - (b.severity === 'major' ? 0 : 1)
        ),
    [conflictsLog]
  );

  const tabs: Array<{ key: DockTab; label: string }> = [
    { key: 'table', label: 'Parcel summary' },
    { key: 'conf', label: 'Conflict log' },
    { key: 'audit', label: 'Audit trail' },
  ];

  const chips: Array<{ key: StatusFilter; label: string; count: number }> = summary
    ? [
        { key: 'all', label: 'All', count: summary.total_parcels },
        { key: 'G', label: 'Green', count: summary.green_count },
        { key: 'Y', label: 'Yellow', count: summary.yellow_count },
        { key: 'R', label: 'Red', count: summary.red_count },
      ]
    : [];

  return (
    <section
      id="dock"
      className="dock-area glass flex flex-col min-h-0 overflow-hidden"
      style={{ gridArea: 'dock' }}
    >
      {/* Top dock bar */}
      <div className="flex items-center gap-[14px] px-3 py-2 border-b border-[rgba(150,178,220,0.13)] flex-none">
        <div className="flex gap-[2px]" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={dockTab === t.key}
              onClick={() => setDockTab(t.key)}
              className={`h-[30px] px-3 rounded-[9px] font-medium transition-colors ${
                dockTab === t.key ? 'bg-[#7fa8ff]/[0.16] text-[#e9eff8]' : 'text-[#93a4bc] hover:text-[#e9eff8]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {dockTab === 'table' && (
          <div className="flex gap-[6px] ml-auto">
            {chips.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setStatusFilter(c.key)}
                className={`h-7 px-[11px] rounded-full border text-[12px] transition-colors ${
                  statusFilter === c.key
                    ? 'text-[#e9eff8] border-[#7fa8ff] bg-[#7fa8ff]/[0.14]'
                    : 'text-[#93a4bc] border-[rgba(150,178,220,0.28)] hover:text-[#e9eff8]'
                }`}
              >
                {c.label} {c.count}
              </button>
            ))}
          </div>
        )}

        <button
          id="dockToggle"
          type="button"
          onClick={toggleDock}
          aria-label="Collapse or expand table"
          className={`w-[30px] h-[30px] rounded-[9px] border border-[rgba(150,178,220,0.28)] bg-transparent text-[#93a4bc] hover:text-[#e9eff8] transition-transform duration-300 ${
            dockTab !== 'table' ? 'ml-auto' : ''
          } ${dockCollapsed ? 'rotate-180' : ''}`}
        >
          &#9662;
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 scroll-thin">
        {dockTab === 'table' && (
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header) => {
                    const isNum = Boolean((header.column.columnDef.meta as { numeric?: boolean })?.numeric);
                    const sorted = header.column.getIsSorted();
                    return (
                      <th
                        key={header.id}
                        onClick={header.column.getToggleSortingHandler()}
                        className={`sticky top-0 bg-[#0d1520] z-[2] mono text-[10.5px] font-medium tracking-[0.08em] uppercase text-[#93a4bc] px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)] cursor-pointer select-none whitespace-nowrap ${
                          isNum ? 'text-right' : 'text-left'
                        }`}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {sorted && (
                          <span className="ml-[6px] text-[#7fa8ff]">{sorted === 'asc' ? '↑' : '↓'}</span>
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.length ? (
                table.getRowModel().rows.map((row) => {
                  const pid = row.original.parcel_id;
                  const isSel = selectedId === pid;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => void selectParcel(pid, { fly: true })}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-[#7fa8ff]/[0.18]' : 'hover:bg-[#7fa8ff]/[0.08]'
                      }`}
                    >
                      {row.getVisibleCells().map((cell) => {
                        const isNum = Boolean((cell.column.columnDef.meta as { numeric?: boolean })?.numeric);
                        return (
                          <td
                            key={cell.id}
                            className={`px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] whitespace-nowrap ${
                              isNum ? 'text-right' : ''
                            }`}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-[#93a4bc]">
                    No parcels match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {dockTab === 'conf' && (
          sortedConflicts.length ? (
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="sticky top-0 bg-[#0d1520] z-[2] mono text-[10.5px] uppercase tracking-[0.08em] text-[#93a4bc]">
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Detected</th>
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Parcel</th>
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Type</th>
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Severity</th>
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Detail</th>
                  <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">State</th>
                </tr>
              </thead>
              <tbody>
                {sortedConflicts.map((c) => (
                  <tr
                    key={String(c.id)}
                    onClick={() => void selectParcel(c.parcel_id, { fly: true })}
                    className="cursor-pointer hover:bg-[#7fa8ff]/[0.08]"
                  >
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] mono whitespace-nowrap">
                      {new Date(c.detected_at).toLocaleTimeString('en-IN', { hour12: false })}
                    </td>
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] mono font-medium">
                      {c.parcel_id}
                    </td>
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] whitespace-nowrap">
                      {c.label}
                      <span className="block mono text-[10.5px] text-[#62738c]">{c.conflict_type}</span>
                    </td>
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-[6px] h-[22px] pl-2 pr-[9px] rounded-full text-[11.5px] font-medium border ${
                          c.severity === 'major' ? PILL_CLS.R : PILL_CLS.Y
                        }`}
                      >
                        <i className={`w-2 h-2 rounded-full ${c.severity === 'major' ? BAR_BG.R : BAR_BG.Y}`} />
                        {c.severity === 'major' ? 'Major' : 'Minor'}
                      </span>
                    </td>
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] text-[#93a4bc] min-w-[260px]">
                      {c.details.detail}
                    </td>
                    <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] whitespace-nowrap">
                      {c.resolved ? (
                        <span className={`inline-flex items-center gap-[6px] h-[22px] pl-2 pr-[9px] rounded-full text-[11.5px] font-medium border ${PILL_CLS.G}`}>
                          <i className={`w-2 h-2 rounded-full ${BAR_BG.G}`} />
                          Resolved
                        </span>
                      ) : (
                        'Open'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-6 text-center text-[#93a4bc]">No conflicts logged.</div>
          )
        )}

        {dockTab === 'audit' && (
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="sticky top-0 bg-[#0d1520] z-[2] mono text-[10.5px] uppercase tracking-[0.08em] text-[#93a4bc]">
                <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Time</th>
                <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Actor</th>
                <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Parcel</th>
                <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Change</th>
                <th className="text-left px-3 py-[9px] border-b border-[rgba(150,178,220,0.13)]">Triggered by</th>
              </tr>
            </thead>
            <tbody>
              {auditLog.map((a) => (
                <tr
                  key={String(a.id)}
                  onClick={() => a.parcel_id && void selectParcel(a.parcel_id, { fly: true })}
                  className={a.parcel_id ? 'cursor-pointer hover:bg-[#7fa8ff]/[0.08]' : ''}
                >
                  <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] mono whitespace-nowrap">
                    {new Date(a.recorded_at).toLocaleTimeString('en-IN', { hour12: false })}
                  </td>
                  <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] whitespace-nowrap">
                    {a.actor}
                  </td>
                  <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] mono font-medium whitespace-nowrap">
                    {a.parcel_id ?? 'Region'}
                  </td>
                  <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] text-[#93a4bc] min-w-[260px]">
                    {a.summary ? (
                      a.summary
                    ) : a.from_status && a.to_status ? (
                      <span className="inline-flex items-center gap-2">
                        <span className={`inline-flex items-center gap-[5px] h-5 px-2 rounded-full text-[11px] border ${PILL_CLS[a.from_status]}`}>
                          {STATUS_LABELS[a.from_status]}
                        </span>
                        <span>&rarr;</span>
                        <span className={`inline-flex items-center gap-[5px] h-5 px-2 rounded-full text-[11px] border ${PILL_CLS[a.to_status]}`}>
                          {STATUS_LABELS[a.to_status]}
                        </span>
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-[7px] border-b border-[rgba(150,178,220,0.07)] text-[#93a4bc] min-w-[240px]">
                    {a.trigger}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};

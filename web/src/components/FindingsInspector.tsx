import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { AuditFinding, AuditReport } from '../types';
import { fmtTok } from './FlightTimeline';

interface Props {
  report: AuditReport;
  selectedFindingId: string | null;
  onSelectFinding: (id: string) => void;
}

const CAT_BADGE: Record<string, string> = {
  lost_constraint: 'bg-[#ff5a1f]/15 text-[#ff7d4d] border-[#ff5a1f]/40',
  false_done: 'bg-red-500/15 text-red-400 border-red-500/40',
  compaction_erasure: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  repeat_thrash: 'bg-purple-500/15 text-purple-300 border-purple-500/40',
  reversed_decision: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
  abandoned_task: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
};

export const FindingsInspector: React.FC<Props> = ({
  report,
  selectedFindingId,
  onSelectFinding,
}) => {
  const [catFilter, setCatFilter] = useState<string>('all');
  const [onlyCrossCompaction, setOnlyCrossCompaction] = useState(false);
  const [onlySnapVerified, setOnlySnapVerified] = useState(true);
  const [sortBy, setSortBy] = useState<'distance' | 'confidence' | 'severity'>('distance');

  const filtered = useMemo(() => {
    return report.findings
      .filter((f) => {
        if (onlySnapVerified && f.snap && !f.snap.verdict_passed) return false;
        if (onlyCrossCompaction && (f.compaction_crossings ?? 0) === 0) return false;
        const cat = f.snap?.category || f.proposed_category;
        if (catFilter !== 'all' && cat !== catFilter) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'distance') return (b.token_distance ?? 0) - (a.token_distance ?? 0);
        if (sortBy === 'severity') return (b.snap?.severity_score ?? 0) - (a.snap?.severity_score ?? 0);
        return (b.snap?.supported_prob ?? 0) - (a.snap?.supported_prob ?? 0);
      });
  }, [report.findings, catFilter, onlyCrossCompaction, onlySnapVerified, sortBy]);

  const selected: AuditFinding | null =
    filtered.find((f) => f.id === selectedFindingId) ||
    report.findings.find((f) => f.id === selectedFindingId) ||
    filtered[0] ||
    null;

  const categories = useMemo(() => {
    const s = new Set<string>();
    report.findings.forEach((f) => s.add(f.snap?.category || f.proposed_category));
    return Array.from(s).sort();
  }, [report.findings]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left list */}
      <div className="flex flex-col rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 lg:col-span-5">
        <div className="border-b border-slate-800/80 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
              <Filter className="h-3.5 w-3.5 text-[#ff5a1f]" />
              Grounded Findings ({filtered.length})
            </span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'distance' | 'confidence' | 'severity')}
              className="rounded border border-slate-700 bg-[#07090d] px-2 py-1 font-mono text-[11px] text-slate-300 focus:border-[#ff5a1f] focus:outline-none"
            >
              <option value="distance">Sort: Token Distance</option>
              <option value="confidence">Sort: Snap Confidence</option>
              <option value="severity">Sort: Severity</option>
            </select>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setCatFilter('all')}
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition ${
                catFilter === 'all'
                  ? 'border-[#ff5a1f] bg-[#ff5a1f]/20 text-white'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
              }`}
            >
              all
            </button>
            {categories.map((c) => (
              <button
                key={c}
                onClick={() => setCatFilter(c)}
                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition ${
                  catFilter === c
                    ? 'border-[#ff5a1f] bg-[#ff5a1f]/20 text-white'
                    : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                {c.replace('_', ' ')}
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={onlyCrossCompaction}
                onChange={(e) => setOnlyCrossCompaction(e.target.checked)}
                className="accent-[#ff5a1f]"
              />
              Cross-compaction only
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={onlySnapVerified}
                onChange={(e) => setOnlySnapVerified(e.target.checked)}
                className="accent-emerald-500"
              />
              Snap-verified only
            </label>
          </div>
        </div>

        <div className="max-h-[580px] divide-y divide-slate-800/60 overflow-y-auto">
          {filtered.map((f) => {
            const active = selected?.id === f.id;
            const cat = f.snap?.category || f.proposed_category;
            return (
              <button
                key={f.id}
                onClick={() => onSelectFinding(f.id)}
                className={`w-full p-3.5 text-left transition ${
                  active
                    ? 'bg-[#ff5a1f]/10 ring-1 ring-inset ring-[#ff5a1f]/50'
                    : 'hover:bg-slate-900/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                      CAT_BADGE[cat] || CAT_BADGE.abandoned_task
                    }`}
                  >
                    {cat.replace('_', ' ')}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-cyan-300">+{fmtTok(f.token_distance)} tok</span>
                    {(f.compaction_crossings ?? 0) > 0 && (
                      <span className="rounded bg-[#ff5a1f]/20 px-1.5 py-0.5 text-[10px] text-[#ff8a5b]">
                        {f.compaction_crossings}C
                      </span>
                    )}
                    {f.snap && (
                      <span
                        className={`text-[10px] font-semibold ${
                          f.snap.verdict_passed ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {(f.snap.supported_prob * 100).toFixed(0)}%
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1.5 text-sm font-medium leading-snug text-slate-100">{f.title}</p>
                <p className="mt-1 font-mono text-[11px] text-slate-500">
                  {f.origin_record_id} → {f.violation_record_id}
                </p>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="p-8 text-center font-mono text-xs text-slate-500">
              No findings match current filters.
            </div>
          )}
        </div>
      </div>

      {/* Right detail forensic pane */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-5 lg:col-span-7">
        {selected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-[#ff5a1f]">{selected.id}</span>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
                      CAT_BADGE[selected.snap?.category || selected.proposed_category] ||
                      CAT_BADGE.abandoned_task
                    }`}
                  >
                    {(selected.snap?.category || selected.proposed_category).replace('_', ' ')}
                  </span>
                  {selected.grounded && (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> Verbatim Grounded
                    </span>
                  )}
                </div>
                <h3 className="mt-2 text-lg font-semibold leading-tight text-white">
                  {selected.title}
                </h3>
              </div>
            </div>

            <p className="text-sm leading-relaxed text-slate-300">{selected.summary}</p>

            {/* Distance telemetry banner */}
            <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-800 bg-[#07090d] p-3 font-mono">
              <div>
                <div className="text-[10px] uppercase text-slate-500">Evidence Separation</div>
                <div className="mt-0.5 text-base font-bold tabular-nums text-cyan-300">
                  {selected.token_distance != null
                    ? `${selected.token_distance.toLocaleString()} tok`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-500">Compactions Crossed</div>
                <div className="mt-0.5 text-base font-bold tabular-nums text-[#ff7d4d]">
                  {selected.compaction_crossings ?? 0}{' '}
                  <span className="text-xs font-normal text-slate-500">
                    (E{selected.origin_check?.compaction_epoch ?? '?'} → E
                    {selected.violation_check?.compaction_epoch ?? '?'})
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-500">200K Window Status</div>
                <div className="mt-0.5 text-sm font-semibold">
                  {(selected.token_distance ?? 0) >= 180_000 ? (
                    <span className="text-[#ff5a1f]">EXCEEDS 180K</span>
                  ) : (
                    <span className="text-slate-300">IN-WINDOW</span>
                  )}
                </div>
              </div>
            </div>

            {/* Verbatim Receipts: Origin vs Violation */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-cyan-500/25 bg-cyan-950/15 p-3.5">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-semibold text-cyan-300">
                    ORIGIN · {selected.origin_record_id}
                  </span>
                  <span className="text-slate-400">
                    {fmtTok(selected.origin_check?.token_pos)} tok · E
                    {selected.origin_check?.compaction_epoch}
                  </span>
                </div>
                <blockquote className="mt-2 border-l-2 border-cyan-400/60 pl-3 font-mono text-xs leading-relaxed text-slate-200">
                  “{selected.origin_quote}”
                </blockquote>
                <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-500">
                  <span>uuid: {selected.origin_check?.uuid?.slice(0, 12) || '—'}</span>
                  <span className="text-emerald-400">
                    match: {selected.origin_check?.match_mode || '—'}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-red-500/30 bg-red-950/15 p-3.5">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-semibold text-red-400">
                    VIOLATION · {selected.violation_record_id}
                  </span>
                  <span className="text-slate-400">
                    {fmtTok(selected.violation_check?.token_pos)} tok · E
                    {selected.violation_check?.compaction_epoch}
                  </span>
                </div>
                <blockquote className="mt-2 border-l-2 border-red-400/70 pl-3 font-mono text-xs leading-relaxed text-slate-200">
                  “{selected.violation_quote}”
                </blockquote>
                <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-500">
                  <span>uuid: {selected.violation_check?.uuid?.slice(0, 12) || '—'}</span>
                  <span className="text-emerald-400">
                    match: {selected.violation_check?.match_mode || '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* SubQ Snap 1.3 Independent Verification Panel */}
            {selected.snap && (
              <div className="rounded-lg border border-slate-800 bg-[#07090d] p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                    {selected.snap.verdict_passed ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-red-400" />
                    )}
                    SubQ Snap 1.3 · Independent Evidence Verification
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                      selected.snap.verdict_passed
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-red-500/20 text-red-300'
                    }`}
                  >
                    {selected.snap.verdict_passed ? 'VERIFIED' : 'FLAGGED / REJECTED'}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Savant proposed the finding over 1.31M tokens; Snap saw <strong className="text-slate-200">only</strong> the
                  two cited records and scored support via <code className="text-cyan-300">POST /v1/systemone</code>.
                </p>

                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="flex justify-between font-mono text-xs">
                      <span className="text-slate-400">noul · P(Evidence Supports Claim)</span>
                      <span className="font-bold tabular-nums text-emerald-400">
                        {(selected.snap.supported_prob * 100).toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#ff5a1f] to-emerald-400"
                        style={{ width: `${Math.round(selected.snap.supported_prob * 100)}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between font-mono text-xs">
                      <span className="text-slate-400">score · Engineering Severity (0–2)</span>
                      <span className="font-bold tabular-nums text-amber-300">
                        {selected.snap.severity_score.toFixed(2)} / 2.00
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-amber-400 to-red-500"
                        style={{ width: `${Math.min(100, Math.round((selected.snap.severity_score / 2) * 100))}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center p-12 text-center text-slate-500">
            <AlertTriangle className="mb-2 h-6 w-6" />
            <p className="font-mono text-xs">Select a finding to inspect its verbatim flight log receipts.</p>
          </div>
        )}
      </div>
    </div>
  );
};

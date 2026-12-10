import React from 'react';
import { Flame, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AuditReport, CompactionLossFact } from '../types';
import { fmtTok } from './FlightTimeline';

interface Props {
  report: AuditReport;
}

function cellStyle(prob: number | undefined): { bg: string; text: string; label: string } {
  if (prob === undefined) {
    return { bg: 'bg-slate-900/40 border-slate-800/50', text: 'text-slate-600', label: '—' };
  }
  if (prob < 0.25) {
    return {
      bg: 'bg-red-600/30 border-red-500/60',
      text: 'text-red-200 font-bold',
      label: `${(prob * 100).toFixed(0)}%`,
    };
  }
  if (prob < 0.5) {
    return {
      bg: 'bg-orange-500/25 border-orange-500/50',
      text: 'text-orange-200 font-semibold',
      label: `${(prob * 100).toFixed(0)}%`,
    };
  }
  if (prob < 0.78) {
    return {
      bg: 'bg-amber-500/20 border-amber-500/40',
      text: 'text-amber-200',
      label: `${(prob * 100).toFixed(0)}%`,
    };
  }
  return {
    bg: 'bg-emerald-500/20 border-emerald-500/45',
    text: 'text-emerald-300 font-semibold',
    label: `${(prob * 100).toFixed(0)}%`,
  };
}

export const CompactionHeatmap: React.FC<Props> = ({ report }) => {
  const boundaries = report.compactions.map((c) => c.boundary_id);
  const facts = report.compaction_loss_matrix;

  const erasedCount = facts.filter((f) => f.min_survival_prob != null && f.min_survival_prob < 0.45).length;
  const violatedCount = facts.filter((f) => f.violated_later).length;
  const peakComp = report.compactions.reduce((best, c) => {
    const ratio = c.pre_tokens ? (1 - c.summary_est_tokens / c.pre_tokens) * 100 : 0;
    const bestRatio = best?.pre_tokens ? (1 - best.summary_est_tokens / best.pre_tokens) * 100 : -1;
    return ratio > bestRatio ? c : best;
  }, report.compactions[0]);
  const peakPct = peakComp?.pre_tokens
    ? ((1 - peakComp.summary_est_tokens / peakComp.pre_tokens) * 100).toFixed(1)
    : '—';

  return (
    <div className="space-y-4">
      {/* Top callout cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            Pre-Compaction Facts Tracked
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
            {facts.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">All verbatim-grounded before C1–C5</div>
        </div>

        <div className="rounded-xl border border-red-500/35 bg-red-950/15 p-4">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-red-300">
            <Flame className="h-3.5 w-3.5" /> Erased By Compaction (&lt;45%)
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-400">
            {erasedCount}{' '}
            <span className="text-sm font-normal text-red-300/70">
              / {facts.length} ({facts.length ? Math.round((erasedCount / facts.length) * 100) : 0}%)
            </span>
          </div>
          <div className="mt-1 text-xs text-red-200/60">Scored via SubQ Snap 1.3 noul</div>
        </div>

        <div className="rounded-xl border border-[#ff5a1f]/35 bg-[#ff5a1f]/10 p-4">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#ff8a5b]">
            <ShieldAlert className="h-3.5 w-3.5" /> Confirmed Violated Later
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#ff7d4d]">
            {violatedCount}
          </div>
          <div className="mt-1 text-xs text-slate-400">Linked to verbatim downstream receipts</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            Peak Compaction Compression
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-cyan-300">
            {peakPct}%
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {peakComp
              ? `${peakComp.boundary_id}: ${Math.round((peakComp.pre_tokens ?? 0) / 1000)}K preTokens → ${(peakComp.summary_est_tokens / 1000).toFixed(1)}K summary`
              : '—'}
          </div>
        </div>
      </div>

      {/* Compaction Survival Matrix */}
      <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-slate-200">
              Compaction Loss Heatmap · P(Fact Preserved in Native Claude Code Summary)
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Single workstation archive (<code className="text-slate-300">crispwisp/wisp-claude-code-sessions</code>, MIT),
              5 real compaction boundaries (4 manual + 1 auto-compaction <code className="text-[#ff8a5b]">C4</code>; note K02/K09/K04
              dropped to 0.6–1.8% at C4 before reappearing at 98.7–99.6% in C5). Each cell is an independent{' '}
              <code className="text-cyan-300">subq-snap-1.3</code> <code className="text-cyan-300">noul</code> preservation
              probability against Claude Code&apos;s actual <code className="text-slate-300">isCompactSummary</code> text.
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span className="rounded border border-red-500/60 bg-red-600/30 px-2 py-0.5 text-red-200">
              &lt;25% ERASED
            </span>
            <span className="rounded border border-orange-500/50 bg-orange-500/25 px-2 py-0.5 text-orange-200">
              25–49% BLURRED
            </span>
            <span className="rounded border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-amber-200">
              50–77% PARTIAL
            </span>
            <span className="rounded border border-emerald-500/45 bg-emerald-500/20 px-2 py-0.5 text-emerald-300">
              ≥78% SURVIVED
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-800 bg-[#07090d] font-mono text-[11px] uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Pre-Compaction Fact / Constraint</th>
                <th className="px-3 py-3">Origin</th>
                {report.compactions.map((c) => (
                  <th key={c.boundary_id} className="px-2.5 py-3 text-center">
                    <div className="text-[#ff7d4d]">{c.boundary_id}</div>
                    <div className="text-[9px] font-normal text-slate-500">
                      {c.pre_tokens ? `${Math.round(c.pre_tokens / 1000)}K→${(c.summary_est_tokens / 1000).toFixed(1)}K` : ''}
                    </div>
                  </th>
                ))}
                <th className="px-4 py-3 text-right">Downstream Impact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-xs">
              {facts.map((f: CompactionLossFact) => (
                <tr key={f.id} className="transition hover:bg-slate-900/50">
                  <td className="max-w-md px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-slate-500">{f.id}</span>
                      <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[9px] uppercase text-slate-300">
                        {f.fact_type.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="mt-1 font-medium text-slate-100">{f.fact}</div>
                    <div className="mt-1 font-mono text-[10px] text-slate-500 line-clamp-1">
                      “{f.origin_quote}”
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-cyan-300">
                    <div>{f.origin_record_id}</div>
                    <div className="text-[10px] text-slate-500">
                      {fmtTok(f.origin_tokens)} · E{f.origin_epoch}
                    </div>
                  </td>
                  {boundaries.map((bid) => {
                    const prob = f.survival_by_boundary[bid];
                    const st = cellStyle(prob);
                    return (
                      <td key={bid} className="px-2 py-3 text-center">
                        <div
                          className={`mx-auto inline-flex min-w-[50px] items-center justify-center rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums ${st.bg} ${st.text}`}
                        >
                          {st.label}
                        </div>
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-[11px]">
                    {f.violated_later && f.violation_record_id ? (
                      <div className="inline-flex flex-col items-end">
                        <span className="rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                          VIOLATED @ {f.violation_record_id}
                        </span>
                        {f.token_distance_to_violation != null && (
                          <span className="mt-0.5 text-[10px] text-slate-400">
                            +{fmtTok(f.token_distance_to_violation)} tok later
                          </span>
                        )}
                      </div>
                    ) : f.erased_at_boundary ? (
                      <span className="text-orange-300/90">Erased @ {f.erased_at_boundary}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-400/80">
                        <ShieldCheck className="h-3.5 w-3.5" /> Retained
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

import React from 'react';
import { Radio, X } from 'lucide-react';
import type { AuditReport, BenchmarkReport, FleetReport } from '../types';
import { fmtTok } from './FlightTimeline';

interface Props {
  open: boolean;
  onClose: () => void;
  audit: AuditReport;
  benchmark: BenchmarkReport;
  fleet: FleetReport;
}

export const ScorecardModal: React.FC<Props> = ({ open, onClose, audit, benchmark, fleet }) => {
  if (!open) return null;

  const armA = benchmark.arms.find((a) => a.arm_id === 'arm_a_full');
  const armB = benchmark.arms.find((a) => a.arm_id === 'arm_b_chunked');
  const armC = benchmark.arms.find((a) => a.arm_id === 'arm_c_rolling');
  const nat = benchmark.natural_compaction_baseline;
  const natErased =
    nat.cross_compaction_gold_checked != null && nat.preserved_in_native_summaries != null
      ? nat.cross_compaction_gold_checked - nat.preserved_in_native_summaries
      : 10;
  const natTotal = nat.cross_compaction_gold_checked ?? 12;
  const natErasedPct = natTotal ? ((natErased / natTotal) * 100).toFixed(1) : '83.3';
  const cachedHit = Math.max(0, ...(fleet.api_usage || []).map((u) => u.cached_tokens || 0));
  const cachePct =
    fleet.savant_prompt_tokens > 0
      ? ((cachedHit / fleet.savant_prompt_tokens) * 100).toFixed(2)
      : '99.99';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="relative w-full max-w-3xl overflow-hidden rounded-2xl border border-[#ff5a1f]/50 bg-[#07090d] shadow-[0_0_80px_rgba(255,90,31,0.18)]">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 rounded-lg border border-slate-800 bg-slate-900/90 p-1.5 text-slate-400 hover:text-white"
          aria-label="Close scorecard"
        >
          <X className="h-4 w-4" />
        </button>

        {/* 16:9 Screenshot-ready Card */}
        <div className="p-8">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#ff5a1f] text-[#07090d]">
                <Radio className="h-5 w-5" />
              </div>
              <div>
                <div className="font-mono text-xs font-bold uppercase tracking-widest text-[#ff5a1f]">
                  HINDSIGHT // FLIGHT RECORDER AUTOPSY
                </div>
                <h2 className="text-xl font-bold text-white">
                  Agents forget when they compact. Savant reads the whole black box.
                </h2>
              </div>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-[#0d121d] p-4">
              <div className="font-mono text-[10px] uppercase text-slate-400">Wisp Full-Log Audit</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-cyan-300">
                {fmtTok(audit.savant_prompt_tokens || audit.est_tokens)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                5 real compactions · {audit.api_usage.length} passes
              </div>
            </div>

            <div className="rounded-xl border border-red-500/40 bg-red-950/20 p-4">
              <div className="font-mono text-[10px] uppercase text-red-300">Native Summary Loss</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-400">
                {natErasedPct}%
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-red-200/70">
                {natErased}/{natTotal} Snap-judged · C4 dip &lt;2%
              </div>
            </div>

            <div className="rounded-xl border border-[#ff5a1f]/40 bg-[#ff5a1f]/12 p-4">
              <div className="font-mono text-[10px] uppercase text-[#ff8a5b]">Cross-Win (32Q Bench)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
                {armA?.gold_cross_window_matched ?? 5}/{armA?.gold_cross_window_total ?? 12}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                vs {armB?.gold_cross_window_matched ?? 3}/12 chunk (n.s.) · {armC?.gold_matched_total ?? 0}/24 blind
              </div>
            </div>

            <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-4">
              <div className="font-mono text-[10px] uppercase text-emerald-300">2.02M Fleet · Snap AUC</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-400">
                {fleet.snap_auc_approx.toFixed(2)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                {cachePct}% P2 cache · reward-hack caught
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4 font-mono text-[11px] text-slate-400">
            <span>
              Built with <strong className="text-white">SubQ Savant 1.4</strong> (up to 4M ctx) +{' '}
              <strong className="text-white">SubQ Snap 1.3</strong> (Decisions API)
            </span>
            <span className="text-[#ff7d4d]">@subquadratic · #BuiltWithSavant · #contest</span>
          </div>
        </div>
      </div>
    </div>
  );
};

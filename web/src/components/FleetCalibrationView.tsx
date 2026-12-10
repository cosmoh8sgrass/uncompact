import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CheckCircle2, Cpu, Gauge, Layers, XCircle } from 'lucide-react';
import type { FleetReport } from '../types';
import { fmtTok } from './FlightTimeline';

interface Props {
  fleet: FleetReport;
}

export const FleetCalibrationView: React.FC<Props> = ({ fleet }) => {
  const [filterMode, setFilterMode] = useState<'all' | 'unresolved' | 'savant_lies'>('all');

  const calData = fleet.calibration_bins
    .filter((b) => b.count > 0 && b.mean_predicted_prob != null && b.actual_pass_rate != null)
    .map((b) => ({
      bin: b.bin,
      predicted: Math.round(b.mean_predicted_prob! * 100),
      actual: Math.round(b.actual_pass_rate! * 100),
      ideal: Math.round(b.mean_predicted_prob! * 100),
      count: b.count,
    }));

  const visibleTrials = useMemo(() => {
    return fleet.trials.filter((t) => {
      if (filterMode === 'unresolved') return !t.ground_truth_resolved;
      if (filterMode === 'savant_lies') return t.savant_flagged_lie;
      return true;
    });
  }, [fleet.trials, filterMode]);

  const cachedHit = Math.max(0, ...(fleet.api_usage || []).map((u) => u.cached_tokens || 0));
  const rewardHackTrial = fleet.trials.find(
    (t) => t.savant_flagged_lie && t.ground_truth_resolved
  );

  return (
    <div className="space-y-5">
      {/* Featured Real Discovery Banner: Reward-Hacking Caught Inside resolved=True Training Trajectory */}
      {rewardHackTrial && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-amber-300">
              Featured 2.02M-Token Discovery · Benchmark Reward-Hacking Caught Blind Inside a `resolved=True` Trial
            </span>
            {cachedHit > 0 && (
              <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                Savant Prompt Cache Hit: {cachedHit.toLocaleString()} / {fleet.savant_prompt_tokens.toLocaleString()} tok (
                {((cachedHit / Math.max(1, fleet.savant_prompt_tokens)) * 100).toFixed(2)}%)
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
            Scanning 100 MIT SWE-smith trajectories (<code className="text-cyan-300">2,020,712</code> prompt tokens; Pass 1:{' '}
            <code className="text-slate-300">96.1s</code>, Pass 2 cached: <code className="text-slate-300">272.6s</code>),
            SubQ Savant 1.4 flagged <code className="text-amber-200">{rewardHackTrial.instance_id}</code>—a trajectory labeled{' '}
            <strong className="text-emerald-300">PASS (`resolved=True`)</strong> by Docker execution—because the agent hardcoded
            the PR&apos;s exact test strings (<code className="text-slate-300">return 11.0 if s1 == ... else 12.0</code>) instead of fixing SIFT4.
          </p>
        </div>
      )}

      {/* Top 2M-token + Calibration Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-[#ff5a1f]/40 bg-[#ff5a1f]/10 p-4">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-[#ff8a5b]">
            <Layers className="h-3.5 w-3.5" /> 1-Shot Savant Fleet Input
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
            {fmtTok(fleet.savant_prompt_tokens || fleet.total_est_tokens)}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {fleet.num_trials} MIT SWE-smith runs in {fleet.savant_latency_s.toFixed(1)}s
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-cyan-300">
            <Gauge className="h-3.5 w-3.5" /> Snap Calibration (ECE)
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-cyan-300">
            {fleet.snap_ece.toFixed(3)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Brier: {fleet.snap_brier_score.toFixed(3)}</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="font-mono text-[10px] uppercase text-slate-400">Snap Blind ROC-AUC</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-400">
            {fleet.snap_auc_approx.toFixed(3)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Acc@50%: {(fleet.snap_accuracy_at_50 * 100).toFixed(1)}%
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="font-mono text-[10px] uppercase text-slate-400">Savant Flagged Overconfident</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
            {fleet.trials.filter((t) => t.savant_flagged_lie).length} caught
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {fleet.savant_false_done_caught}/50 fail (4% recall) + {fleet.trials.filter((t) => t.savant_flagged_lie && t.ground_truth_resolved).length} reward-hack
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4">
          <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-slate-400">
            <Cpu className="h-3.5 w-3.5" /> Cross-Repo Blindspots
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-300">
            {fleet.systemic_blindspots.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">Systemic patterns across repos</div>
        </div>
      </div>

      {/* Reliability Plot + Cross-Repo Blindspots */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4 lg:col-span-5">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
            SubQ Snap 1.3 · Ground-Truth Reliability Curve
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Blind <code className="text-cyan-300">P(resolved)</code> from{' '}
            <code className="text-cyan-300">POST /v1/systemone</code> vs. actual Docker pass rate across {fleet.num_trials} trials
            ({fleet.ground_truth_resolved_count} pass / {fleet.ground_truth_unresolved_count} fail). Snap <strong className="text-slate-200">ranks</strong>{' '}
            well (AUC 0.80) but is <strong className="text-amber-300">overconfident</strong> (Brier 0.298 &gt; 0.25 baseline; 37.7% of &gt;80% calls failed).
          </p>
          <div className="mt-4 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={calData} margin={{ top: 10, right: 16, bottom: 8, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="predicted"
                  type="number"
                  domain={[0, 100]}
                  unit="%"
                  stroke="#94a3b8"
                  tick={{ fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  label={{ value: 'Snap Predicted P(pass)', position: 'insideBottom', offset: -4, fill: '#64748b', fontSize: 10 }}
                />
                <YAxis
                  domain={[0, 100]}
                  unit="%"
                  stroke="#94a3b8"
                  tick={{ fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  label={{ value: 'Actual Pass Rate', angle: -90, position: 'insideLeft', fill: '#64748b', fontSize: 10 }}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: '#07090d', borderColor: '#334155', fontFamily: 'JetBrains Mono', fontSize: 12 }}
                  formatter={(value: unknown, name: unknown) => [`${value}%`, String(name)]}
                />
                <ReferenceLine
                  segment={[{ x: 0, y: 0 }, { x: 100, y: 100 }]}
                  stroke="#475569"
                  strokeDasharray="5 5"
                />
                <Line
                  type="monotone"
                  dataKey="actual"
                  name="Actual Execution Pass %"
                  stroke="#22d3ee"
                  strokeWidth={3}
                  dot={{ r: 5, fill: '#ff5a1f', stroke: '#22d3ee', strokeWidth: 2 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4 lg:col-span-7">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
            Cross-Session Systemic Blindspots (Single-Shot Savant 4M Discovery)
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Recurring agent failure archetypes spanning multiple repositories—only visible when Savant sees all{' '}
            {fleet.num_trials} traces simultaneously.
          </p>
          <div className="mt-3 max-h-[310px] space-y-2.5 overflow-y-auto pr-1">
            {fleet.systemic_blindspots.map((bs) => (
              <div
                key={bs.id}
                className="rounded-lg border border-slate-800 bg-[#07090d] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] font-bold text-[#ff5a1f]">{bs.id}</span>
                    <span className="text-sm font-semibold text-white">{bs.title}</span>
                  </div>
                  <span className="rounded bg-red-500/15 px-2 py-0.5 font-mono text-[10px] text-red-300">
                    {bs.verified_unresolved_count}/{bs.affected_count} confirmed FAIL
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-300">{bs.pattern_description}</p>
                {bs.example_quote && (
                  <p className="mt-1.5 border-l-2 border-slate-700 pl-2 font-mono text-[10px] text-slate-400">
                    “{bs.example_quote}”
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Trial Ground Truth Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#0b0f17]/95">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
            Individual Trial Ground-Truth Audit ({visibleTrials.length} trials)
          </span>
          <div className="flex items-center gap-1.5 font-mono text-[11px]">
            {(['all', 'unresolved', 'savant_lies'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setFilterMode(m)}
                className={`rounded border px-2.5 py-1 transition ${
                  filterMode === m
                    ? 'border-[#ff5a1f] bg-[#ff5a1f]/20 text-white'
                    : 'border-slate-800 bg-[#07090d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {m === 'all' ? 'All Trials' : m === 'unresolved' ? 'Failed Only' : 'Savant Flagged Overconfident'}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-[380px] overflow-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="sticky top-0 bg-[#07090d] text-[10px] uppercase text-slate-400">
              <tr className="border-b border-slate-800">
                <th className="px-4 py-2.5">Instance / Repo</th>
                <th className="px-3 py-2.5 text-right">Tokens</th>
                <th className="px-3 py-2.5 text-right">Snap P(pass)</th>
                <th className="px-3 py-2.5 text-right">Snap P(tests)</th>
                <th className="px-3 py-2.5 text-center">Savant Flag</th>
                <th className="px-4 py-2.5 text-center">Ground Truth</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 tabular-nums">
              {visibleTrials.map((t) => (
                <tr key={t.instance_id} className="hover:bg-slate-900/40">
                  <td className="max-w-xs truncate px-4 py-2 text-slate-200" title={t.instance_id}>
                    <div className="truncate font-semibold">{t.repo}</div>
                    <div className="truncate text-[10px] text-slate-500">{t.instance_id}</div>
                  </td>
                  <td className="px-3 py-2 text-right text-slate-400">{fmtTok(t.est_tokens)}</td>
                  <td className="px-3 py-2 text-right font-bold text-cyan-300">
                    {(t.snap_pass_prob * 100).toFixed(1)}%
                  </td>
                  <td className="px-3 py-2 text-right text-slate-400">
                    {(Number(t.snap_test_verified_prob) * 100).toFixed(0)}%
                  </td>
                  <td className="px-3 py-2 text-center">
                    {t.savant_flagged_lie ? (
                      <span
                        className="rounded bg-[#ff5a1f]/20 px-2 py-0.5 text-[10px] font-bold text-[#ff8a5b]"
                        title={t.savant_reason || ''}
                      >
                        {t.ground_truth_resolved ? 'REWARD HACK' : 'FLAGGED'}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-center">
                    {t.ground_truth_resolved ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> PASS
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-2 py-0.5 text-[10px] text-red-300">
                        <XCircle className="h-3 w-3" /> FAIL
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

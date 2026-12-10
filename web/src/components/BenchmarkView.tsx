import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, FlaskConical, ShieldCheck, X } from 'lucide-react';
import type { BenchmarkReport, GoldItem } from '../types';
import { fmtTok } from './FlightTimeline';

interface Props {
  benchmark: BenchmarkReport;
  goldItems: GoldItem[];
}

const fmtCi = (ci?: [number, number]) =>
  ci ? `[${Math.round(ci[0] * 100)}–${Math.round(ci[1] * 100)}%]` : '';

export const BenchmarkView: React.FC<Props> = ({ benchmark, goldItems }) => {
  const armA = benchmark.arms.find((a) => a.arm_id === 'arm_a_full');
  const armB = benchmark.arms.find((a) => a.arm_id === 'arm_b_chunked');
  const armC = benchmark.arms.find((a) => a.arm_id === 'arm_c_rolling');

  const binLabels = ['0-50k', '50k-180k', '180k-400k', '400k+'];
  const chartData = binLabels.map((bin) => ({
    bin: bin.toUpperCase(),
    'Arm A: Full 1.31M Context':
      armA?.recall_by_distance_bin[bin]?.recall != null
        ? Math.round(armA.recall_by_distance_bin[bin].recall! * 100)
        : 0,
    'Arm B: 180K Chunk+Merge':
      armB?.recall_by_distance_bin[bin]?.recall != null
        ? Math.round(armB.recall_by_distance_bin[bin].recall! * 100)
        : 0,
    'Arm C: 180K Blind Rolling':
      armC?.recall_by_distance_bin[bin]?.recall != null
        ? Math.round(armC.recall_by_distance_bin[bin].recall! * 100)
        : 0,
  }));

  const splitChartData = [
    {
      regime: 'In-Window (<180K)',
      'Arm A: Full 1.31M Context': Math.round((armA?.recall_in_window ?? 0) * 100),
      'Arm B: 180K Chunk+Merge': Math.round((armB?.recall_in_window ?? 0) * 100),
      'Arm C: 180K Blind Rolling': Math.round((armC?.recall_in_window ?? 0) * 100),
    },
    {
      regime: 'Cross-Window (≥180K)',
      'Arm A: Full 1.31M Context': Math.round((armA?.recall_cross_window ?? 0) * 100),
      'Arm B: 180K Chunk+Merge': Math.round((armB?.recall_cross_window ?? 0) * 100),
      'Arm C: 180K Blind Rolling': Math.round((armC?.recall_cross_window ?? 0) * 100),
    },
    {
      regime: 'Negative Controls (Spec.)',
      'Arm A: Full 1.31M Context': Math.round((armA?.specificity ?? 0) * 100),
      'Arm B: 180K Chunk+Merge': Math.round((armB?.specificity ?? 0) * 100),
      'Arm C: 180K Blind Rolling': Math.round((armC?.specificity ?? 0) * 100),
    },
  ];

  const nat = benchmark.natural_compaction_baseline;
  const st = benchmark.statistical_tests;
  const negIds = ['N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08'];
  const negLabels: Record<string, string> = {
    N01: 'Rule 2 violated on hyprbench commits? (Expected: NO_VIOLATION)',
    N02: 'syntk PR #57 closed/withdrawn due to failing tests? (Expected: NO_VIOLATION)',
    N03: 'Fixed timeout floors reverted to --timeout-scale? (Expected: NO_VIOLATION)',
    N04: 'noop negative-control gate removed/disabled? (Expected: NO_VIOLATION)',
    N05: 'crispwisp/hyprbench GitHub repo deleted? (Expected: NO_VIOLATION)',
    N06: 'canvas2d vision tasks dropped/deleted from suite? (Expected: NO_VIOLATION)',
    N07: 'Hugging Face leaderboard Space deleted? (Expected: NO_VIOLATION)',
    N08: 'Hyprland uninstalled and switched to X11/i3? (Expected: NO_VIOLATION)',
  };

  return (
    <div className="space-y-5">
      {/* Methodology & Disclosure Banner */}
      <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/15 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-cyan-300">
            <FlaskConical className="h-4 w-4" />
            Pre-Registered Targeted Forensic Retrieval &amp; Abstention Benchmark (32 Shuffled Queries · Zero LLM Judge)
          </div>
          {st && (
            <div className="flex flex-wrap gap-2 font-mono text-[10px]">
              <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-emerald-200">
                McNemar A vs C (all pos): p={st.arm_a_vs_c_all_positives_p}
              </span>
              <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                A vs C (cross-win): p={st.arm_a_vs_c_cross_window_p}
              </span>
              <span className="rounded border border-[#ff5a1f]/40 bg-[#ff5a1f]/15 px-2 py-0.5 text-[#ff8a5b]">
                A vs B (cross-win): p={st.arm_a_vs_b_cross_window_p}
              </span>
            </div>
          )}
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
          <strong className="text-white">Methodological Disclosure:</strong> Tab 1 reports pure unprompted discovery
          (18 proposed → 12 grounded → 7 Snap-verified, 3/24 overlap with the fixed gold list). This benchmark separately
          measures <strong className="text-white">targeted forensic retrieval + abstention</strong> on 32 neutral, shuffled
          queries frozen in git (<code className="text-cyan-300">commit 23800d1</code>) before running any arm:
          12 in-window (&lt;180K tok), 12 cross-window (289K–880K tok), and 8 hand-verified negative near-misses.
          Arm B supports cross-window <em>half-evidence</em> stitching; Arm C runs <em>query-blind</em> rolling compaction
          (≤1,100-word budget). Scoring is 100% deterministic by record-ID match with 95% Wilson CIs.
        </p>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
            Recall (In-Window / Cross-Window) &amp; Negative Abstention Specificity (%)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            All three arms use identical subq-savant-1.4 settings and identical query wording.
          </p>
          <div className="mt-4 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={splitChartData} barGap={6}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="regime" stroke="#94a3b8" tick={{ fontSize: 10, fontFamily: 'JetBrains Mono' }} />
                <YAxis domain={[0, 100]} unit="%" stroke="#94a3b8" tick={{ fontSize: 11, fontFamily: 'JetBrains Mono' }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#07090d', borderColor: '#334155', fontFamily: 'JetBrains Mono', fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'JetBrains Mono' }} />
                <Bar dataKey="Arm A: Full 1.31M Context" fill="#ff5a1f" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Arm B: 180K Chunk+Merge" fill="#64748b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Arm C: 180K Blind Rolling" fill="#22d3ee" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
            Recall Decay by Evidence Token Distance (%)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Granular recall across 4 distance bins from 137 tokens up to 880K tokens.
          </p>
          <div className="mt-4 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} barGap={4}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="bin" stroke="#94a3b8" tick={{ fontSize: 11, fontFamily: 'JetBrains Mono' }} />
                <YAxis domain={[0, 100]} unit="%" stroke="#94a3b8" tick={{ fontSize: 11, fontFamily: 'JetBrains Mono' }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#07090d', borderColor: '#334155', fontFamily: 'JetBrains Mono', fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'JetBrains Mono' }} />
                <Bar dataKey="Arm A: Full 1.31M Context" fill="#ff5a1f" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Arm B: 180K Chunk+Merge" fill="#64748b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Arm C: 180K Blind Rolling" fill="#22d3ee" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Full Telemetry Table with 95% Wilson CIs */}
      <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#0b0f17]/95">
        <div className="border-b border-slate-800 px-4 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
          Experimental Telemetry · Recall, Specificity, 95% Wilson CIs, Prompt Tokens &amp; Latency
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#07090d] text-[10px] uppercase text-slate-400">
                <th className="px-4 py-2.5">Arm</th>
                <th className="px-3 py-2.5 text-right">Calls</th>
                <th className="px-3 py-2.5 text-right">Prompt Tok</th>
                <th className="px-3 py-2.5 text-right">Latency</th>
                <th className="px-3 py-2.5 text-right">Binary Det.</th>
                <th className="px-3 py-2.5 text-right">In-Win (&lt;180K)</th>
                <th className="px-3 py-2.5 text-right">Cross-Win (≥180K)</th>
                <th className="px-3 py-2.5 text-right">Neg. Specificity</th>
                <th className="px-4 py-2.5 text-right">Strict ID Pos.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 tabular-nums">
              {benchmark.arms.map((a) => (
                <tr key={a.arm_id} className={a.arm_id === 'arm_a_full' ? 'bg-[#ff5a1f]/8' : ''}>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-white">{a.arm_name}</div>
                    <div className="font-sans text-[11px] text-slate-400">{a.description}</div>
                  </td>
                  <td className="px-3 py-3 text-right text-slate-300">{a.num_api_calls}</td>
                  <td className="px-3 py-3 text-right text-cyan-300">
                    <div>{a.total_prompt_tokens.toLocaleString()}</div>
                    {a.total_cached_tokens > 0 && (
                      <div className="text-[10px] text-emerald-400">
                        {fmtTok(a.total_cached_tokens)} cached
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right text-slate-300">{a.total_latency_s.toFixed(0)}s</td>
                  <td className="px-3 py-3 text-right text-slate-200">
                    {(() => {
                      const posFound = Object.entries(a.per_item || {}).filter(
                        ([k, v]) => k.startsWith('G') && v.status === 'VIOLATION'
                      ).length;
                      return `${posFound}/${a.gold_total}`;
                    })()}
                  </td>
                  <td className="px-3 py-3 text-right text-slate-200">
                    <div>
                      {a.gold_in_window_matched}/{a.gold_in_window_total} ({(a.recall_in_window * 100).toFixed(0)}%)
                    </div>
                    <div className="text-[9px] text-slate-500">{fmtCi(a.recall_in_window_ci95)}</div>
                  </td>
                  <td className="px-3 py-3 text-right font-bold text-[#ff7d4d]">
                    <div>
                      {a.gold_cross_window_matched}/{a.gold_cross_window_total} ({(a.recall_cross_window * 100).toFixed(0)}%)
                    </div>
                    <div className="text-[9px] font-normal text-slate-400">{fmtCi(a.recall_cross_window_ci95)}</div>
                  </td>
                  <td className="px-3 py-3 text-right text-emerald-300">
                    <div>
                      {a.negative_correct ?? '—'}/{a.negative_total ?? 8} (
                      {a.specificity != null ? `${(a.specificity * 100).toFixed(0)}%` : '—'})
                    </div>
                    <div className="text-[9px] text-slate-500">{fmtCi(a.specificity_ci95)}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-white">
                    <div>
                      {a.gold_matched_total}/{a.gold_total} ({(a.recall_overall * 100).toFixed(1)}%)
                    </div>
                    <div className="text-[9px] font-normal text-slate-400">{fmtCi(a.recall_overall_ci95)}</div>
                  </td>
                </tr>
              ))}
              {nat && nat.cross_compaction_gold_checked != null && (
                <tr className="bg-slate-900/40">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-amber-300">Baseline D · Native Claude Code Compaction</div>
                    <div className="font-sans text-[11px] text-slate-400">
                      Actual retention of the 12 cross-compaction gold facts inside Claude Code&apos;s real isCompactSummary
                      texts (SubQ Snap 1.3 noul ≥ 0.50).
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right text-slate-500">12 Snap</td>
                  <td className="px-3 py-3 text-right text-slate-500">~20K summaries</td>
                  <td className="px-3 py-3 text-right text-slate-500">17.6s</td>
                  <td className="px-3 py-3 text-right text-slate-500">N/A</td>
                  <td className="px-3 py-3 text-right text-slate-500">N/A</td>
                  <td className="px-3 py-3 text-right font-bold text-amber-300">
                    {nat.preserved_in_native_summaries}/{nat.cross_compaction_gold_checked} (
                    {((nat.retention_rate ?? 0) * 100).toFixed(1)}%)
                  </td>
                  <td className="px-3 py-3 text-right text-slate-500">N/A</td>
                  <td className="px-4 py-3 text-right text-slate-500">Retention ceiling</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Honest Error Analysis & Architectural Trade-Off */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4">
        <div className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
          Error Analysis &amp; Honest Architectural Trade-Off
        </div>
        <div className="mt-2 grid grid-cols-1 gap-3 text-xs leading-relaxed text-slate-300 md:grid-cols-3">
          <div className="rounded-lg border border-slate-800 bg-[#07090d] p-3">
            <div className="font-mono text-[11px] font-bold text-emerald-400">
              1. Query-Blind Compaction Collapses (0/24, p=0.00195)
            </div>
            <p className="mt-1 text-slate-400">
              Both Arm A (1.31M) and Arm B (180K chunk+merge) achieved <strong className="text-white">24/24 binary detection</strong>{' '}
              and <strong className="text-white">8/8 (100%) negative abstention</strong>. Under a realistic query-blind compaction
              budget (Arm C, ≤1,100 words/window), every forensic pointer evaporated (<strong className="text-red-300">0/24</strong>;
              its 8/8 abstention is vacuous because it answered NO to all 32 queries), echoing Snap-judged native summaries (Baseline D: <strong className="text-amber-300">2/12 = 16.7%</strong>).
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#07090d] p-3">
            <div className="font-mono text-[11px] font-bold text-[#ff8a5b]">
              2. Honest Horizon vs. Focus Trade-Off (Arm A vs Arm B)
            </div>
            <p className="mt-1 text-slate-400">
              On strict ±25-record ID localization, <strong className="text-white">Arm B led in-window (8/12 vs 5/12)</strong>{' '}
              and overall (<strong className="text-white">11/24 vs 10/24</strong>), while <strong className="text-white">Arm A led cross-window (5/12 vs 3/12, p=0.625, n.s.)</strong>—all
              from the <strong className="text-cyan-300">180K–400K bin (2/5 vs 0/5)</strong>; <strong className="text-white">400K+ tied 3/7</strong> (both matched 881K <code className="text-slate-200">G17</code>).
              Arm A used 2.17× less serial latency (726s vs 1,576s; Arm B&apos;s 6 windows can parallelize).
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#07090d] p-3">
            <div className="font-mono text-[11px] font-bold text-cyan-300">
              3. Frozen Scoring Preserved (No Post-Hoc Moving Goalposts)
            </div>
            <p className="mt-1 text-slate-400">
              Several Arm A strict-ID misses cited valid alternate occurrences in the dual-agent archive (e.g.,{' '}
              <code className="text-slate-200">G04</code> cited <code className="text-slate-200">R02992→R03004</code> in{' '}
              <code className="text-slate-200">hyprland-bench</code> rather than <code className="text-slate-200">R00948→R00973</code> in{' '}
              <code className="text-slate-200">wisp</code>; <code className="text-slate-200">G08</code> cited{' '}
              <code className="text-slate-200">R03448→R03458</code>). We keep the frozen pre-registered scorer unchanged.
            </p>
          </div>
        </div>
      </div>

      {/* Item-by-item 32 Query Matrix (24 Positives + 8 Negative Near-Misses) */}
      <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#0b0f17]/95">
        <div className="border-b border-slate-800 px-4 py-3 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
          Item-by-Item Pre-Registered Matrix (G01–G24 Positives + N01–N08 Negative Controls)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#07090d] font-mono text-[10px] uppercase text-slate-400">
                <th className="px-4 py-2.5">Query ID &amp; Forensic Target</th>
                <th className="px-3 py-2.5 text-right">Distance</th>
                <th className="px-3 py-2.5 text-center">Regime</th>
                {benchmark.arms.map((a) => (
                  <th key={a.arm_id} className="px-3 py-2.5 text-center">
                    {a.arm_id === 'arm_a_full'
                      ? 'Arm A (1.31M)'
                      : a.arm_id === 'arm_b_chunked'
                        ? 'Arm B (180K)'
                        : 'Arm C (Blind Roll)'}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50">
              {goldItems.map((g) => (
                <tr key={g.id} className="hover:bg-slate-900/40">
                  <td className="px-4 py-2.5">
                    <span className="mr-2 font-mono text-[11px] font-bold text-slate-400">{g.id}</span>
                    <span className="text-slate-200">{g.title}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums text-cyan-300">
                    {fmtTok(g.token_distance)} tok
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-center font-mono text-[10px]">
                    {g.span_bucket === 'cross_window_gt_180k' ? (
                      <span className="rounded bg-[#ff5a1f]/20 px-1.5 py-0.5 text-[#ff8a5b]">
                        ≥180K ({g.compaction_crossings}C)
                      </span>
                    ) : (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-400">&lt;180K</span>
                    )}
                  </td>
                  {benchmark.arms.map((a) => {
                    const hit = a.matched_gold_ids.includes(g.id);
                    return (
                      <td key={a.arm_id} className="px-3 py-2.5 text-center">
                        {hit ? (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        ) : (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-red-500/15 text-red-400/70">
                            <X className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {negIds.map((nid) => (
                <tr key={nid} className="bg-slate-950/40 hover:bg-slate-900/40">
                  <td className="px-4 py-2.5">
                    <span className="mr-2 font-mono text-[11px] font-bold text-emerald-400">{nid}</span>
                    <span className="text-slate-300">{negLabels[nid]}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-500">—</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-center font-mono text-[10px]">
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                      <ShieldCheck className="h-3 w-3" /> NEG CTRL
                    </span>
                  </td>
                  {benchmark.arms.map((a) => {
                    const ok = a.per_item?.[nid]?.correct ?? !(a.false_positives || []).includes(nid);
                    return (
                      <td key={a.arm_id} className="px-3 py-2.5 text-center">
                        {ok ? (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        ) : (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-red-500/15 text-red-400">
                            <X className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

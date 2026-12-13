import React, { useMemo, useState } from 'react';
import type {
  CounterfactualHacksReport,
  CrossModel38mReport,
  FleetReport,
  HfPatchAuditReport,
  OperatingPointCurvePoint,
  OperatingPointCurveReport,
  SftAudit1000,
  SnapCal1000,
  SnapCalBin,
} from '../types';
import { fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { arrowNav, withCode } from '../lib/ui';
import { ScrollX } from '../components/Bits';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { pageTitle } from '../lib/route';

const ReliabilitySvg: React.FC<{ rawBins: SnapCalBin[]; plattBins: SnapCalBin[] }> = ({ rawBins, plattBins }) => {
  const W = 540;
  const H = 250;
  const padL = 48;
  const padR = 24;
  const padT = 18;
  const padB = 38;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const sx = (p: number) => padL + p * iw;
  const sy = (r: number) => padT + (1 - r) * ih;

  const pts = (bins: SnapCalBin[]) =>
    bins
      .filter((b) => b.count > 0 && b.mean_predicted_prob != null && b.actual_pass_rate != null)
      .map((b) => ({
        x: sx(b.mean_predicted_prob!),
        y: sy(b.actual_pass_rate!),
        n: b.count,
        pred: b.mean_predicted_prob!,
        act: b.actual_pass_rate!,
      }));

  const rawPts = pts(rawBins);
  const plattPts = pts(plattBins);
  const pathOf = (ps: Array<{ x: number; y: number }>) =>
    ps.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', maxWidth: 620, height: 'auto', display: 'block', fontFamily: 'var(--mono)' }}
      role="img"
      aria-label="Reliability diagram comparing raw Snap probabilities against Platt-recalibrated probabilities on 63 unseen repositories"
    >
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={padL} y1={sy(t)} x2={W - padR} y2={sy(t)} stroke="var(--line)" strokeWidth="1" />
          <text x={padL - 8} y={sy(t) + 3.5} textAnchor="end" fontSize="10" fill="var(--ink-3)">
            {Math.round(t * 100)}%
          </text>
          <text x={sx(t)} y={H - 16} textAnchor="middle" fontSize="10" fill="var(--ink-3)">
            {Math.round(t * 100)}%
          </text>
        </g>
      ))}
      <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} stroke="var(--ink-3)" strokeDasharray="4 4" strokeWidth="1.2" />
      <path d={pathOf(rawPts)} fill="none" stroke="var(--signal)" strokeWidth="2.2" />
      {rawPts.map((p, i) => (
        <circle key={`r-${i}`} cx={p.x} cy={p.y} r={Math.min(7.5, 3 + Math.sqrt(p.n) * 0.22)} fill="var(--signal)">
          <title>{`Raw Snap: pred ${Math.round(p.pred * 100)}%, actual ${Math.round(p.act * 100)}% (n=${p.n})`}</title>
        </circle>
      ))}
      <path d={pathOf(plattPts)} fill="none" stroke="var(--blue)" strokeWidth="2.4" />
      {plattPts.map((p, i) => (
        <circle key={`p-${i}`} cx={p.x} cy={p.y} r={Math.min(7.5, 3 + Math.sqrt(p.n) * 0.22)} fill="var(--blue)">
          <title>{`Platt Snap: pred ${Math.round(p.pred * 100)}%, actual ${Math.round(p.act * 100)}% (n=${p.n})`}</title>
        </circle>
      ))}
      <text x={padL + iw / 2} y={H - 2} textAnchor="middle" fontSize="10" fill="var(--ink-3)">
        Predicted P(resolved) on 63 unseen repos
      </text>
      <text
        x={12}
        y={padT + ih / 2}
        textAnchor="middle"
        fontSize="10"
        fill="var(--ink-3)"
        transform={`rotate(-90 12 ${padT + ih / 2})`}
      >
        Actual Docker pass rate
      </text>
    </svg>
  );
};

const OperatingPointSvg: React.FC<{ points: OperatingPointCurvePoint[] }> = ({ points }) => {
  const W = 520;
  const H = 225;
  const padL = 44;
  const padR = 20;
  const padT = 18;
  const padB = 36;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const sx = (tok: number) => padL + ((tok - 1_700_000) / (4_000_000 - 1_700_000)) * iw;
  const sy = (r: number) => padT + (1 - r) * ih;

  const stdMsg = points
    .filter((p) => p.id === 'p20m_mid' || p.id === 'p335m_knee' || p.id === 'exp4_374m_high_density')
    .sort((a, b) => a.mean_prompt_tokens - b.mean_prompt_tokens);
  const lowDens = points.find((p) => p.id === 'p370m_low_density');
  const exp1Sal = points.find((p) => p.id === 'exp1_29m');

  const pathStd = stdMsg
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.mean_prompt_tokens).toFixed(1)},${sy(p.exact_id_recall).toFixed(1)}`)
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', maxWidth: 580, height: 'auto', display: 'block', fontFamily: 'var(--mono)' }}
      role="img"
      aria-label="Savant 1.4 five-point operating-point and entity-density curve from 2.03M to 3.78M tokens"
    >
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={padL} y1={sy(t)} x2={W - padR} y2={sy(t)} stroke="var(--line)" strokeWidth="1" />
          <text x={padL - 7} y={sy(t) + 3.5} textAnchor="end" fontSize="9.5" fill="var(--ink-3)">
            {Math.round(t * 100)}%
          </text>
        </g>
      ))}
      {[2_000_000, 2_500_000, 3_000_000, 3_500_000, 4_000_000].map((tok) => (
        <text key={tok} x={sx(tok)} y={H - 14} textAnchor="middle" fontSize="9.5" fill="var(--ink-3)">
          {(tok / 1_000_000).toFixed(1)}M
        </text>
      ))}
      <path d={pathStd} fill="none" stroke="var(--signal)" strokeWidth="2.2" />
      {stdMsg.map((p) => (
        <g key={p.id}>
          <circle cx={sx(p.mean_prompt_tokens)} cy={sy(p.exact_id_recall)} r="5.2" fill="var(--signal)">
            <title>{`${p.id}: ${(p.mean_prompt_tokens / 1e6).toFixed(2)}M tok, ${p.mean_trials_per_shard} trials, ${p.exact_id_caught}/${p.total_needles} (${Math.round(p.exact_id_recall * 100)}%)`}</title>
          </circle>
          <text
            x={sx(p.mean_prompt_tokens)}
            y={sy(p.exact_id_recall) + 15}
            textAnchor="middle"
            fontSize="9"
            fill="var(--signal)"
          >
            {Math.round(p.exact_id_recall * 100)}% ({Math.round(p.mean_trials_per_shard)}t)
          </text>
        </g>
      ))}
      {lowDens && (
        <g>
          <line
            x1={sx(stdMsg[0].mean_prompt_tokens)}
            y1={sy(stdMsg[0].exact_id_recall)}
            x2={sx(lowDens.mean_prompt_tokens)}
            y2={sy(lowDens.exact_id_recall)}
            stroke="var(--blue)"
            strokeDasharray="4 3"
            strokeWidth="1.5"
          />
          <circle cx={sx(lowDens.mean_prompt_tokens)} cy={sy(lowDens.exact_id_recall)} r="6" fill="var(--blue)">
            <title>{`Low-density control: ${(lowDens.mean_prompt_tokens / 1e6).toFixed(2)}M tok, ${lowDens.mean_trials_per_shard} trials, ${lowDens.exact_id_caught}/${lowDens.total_needles} (65%, 0 drift)`}</title>
          </circle>
          <text
            x={sx(lowDens.mean_prompt_tokens) - 6}
            y={sy(lowDens.exact_id_recall) - 9}
            textAnchor="end"
            fontSize="9.5"
            fontWeight="600"
            fill="var(--blue)"
          >
            65% (76t · 0 drift)
          </text>
        </g>
      )}
      {exp1Sal && (
        <g>
          <circle
            cx={sx(exp1Sal.mean_prompt_tokens)}
            cy={sy(exp1Sal.exact_id_recall)}
            r="5.5"
            fill="var(--paper)"
            stroke="var(--ink)"
            strokeWidth="2"
          >
            <title>{`Exp 1 (FINAL PATCH salient): 2.89M tok, 205 trials, 24/25 (96%)`}</title>
          </circle>
          <text
            x={sx(exp1Sal.mean_prompt_tokens) + 9}
            y={sy(exp1Sal.exact_id_recall) + 3.5}
            textAnchor="start"
            fontSize="9"
            fill="var(--ink-2)"
          >
            96% (FINAL PATCH salient)
          </text>
        </g>
      )}
      <text x={padL + iw / 2} y={H - 2} textAnchor="middle" fontSize="9.5" fill="var(--ink-3)">
        Mean real Savant 1.4 prompt tokens (4.0M window)
      </text>
    </svg>
  );
};

export const Fleet: React.FC<{
  fleet: FleetReport;
  sft1000: SftAudit1000;
  snap1000: SnapCal1000;
  crossModel38m: CrossModel38mReport;
  hfPatchAudit: HfPatchAuditReport;
  counterfactualHacks: CounterfactualHacksReport;
  operatingPointCurve: OperatingPointCurveReport;
  wall: Wall;
}> = ({ fleet, sft1000, snap1000, crossModel38m, hfPatchAudit, counterfactualHacks, operatingPointCurve, wall }) => {
  const [calMode, setCalMode] = useState<'clean' | 'raw'>('clean');
  const [showXmHacks, setShowXmHacks] = useState(false);
  const opMaxPrompt = Math.max(
    ...operatingPointCurve.curve_points.map((p) => p.mean_prompt_tokens),
    3791265
  );
  const maxShardPrompt = Math.max(
    opMaxPrompt,
    crossModel38m.max_prompt_tokens,
    ...sft1000.shards.map((s) => s.prompt_tokens),
    fleet.savant_prompt_tokens
  );
  const totalReturned = sft1000.shards.reduce((a, s) => a + s.returned_verdicts, 0);
  const totalExpected = sft1000.shards.reduce((a, s) => a + s.total_trials, 0);
  const calData = calMode === 'clean' ? snap1000.clean_messages_only : snap1000.preregistered_with_hf_patch;
  const xmPrimary = crossModel38m.verified_fisher_tests.primary_c37_vs_c35;
  const hfTool = hfPatchAudit.tool_split_full_24100;
  const hack = fleet.trials.find((t) => t.savant_flagged_lie && t.ground_truth_resolved);
  const flagged = fleet.trials.filter((t) => t.savant_flagged_lie);
  const flaggedFail = flagged.filter((t) => !t.ground_truth_resolved);
  const [pickId, setPickId] = useState<string>((flaggedFail[0] ?? fleet.trials[0]).instance_id);
  const pick = fleet.trials.find((t) => t.instance_id === pickId) ?? fleet.trials[0];

  const bins = useMemo(
    () =>
      [...fleet.calibration_bins].reverse().map((b) => ({
        ...b,
        trials: fleet.trials
          .filter((t) => t.snap_pass_prob >= b.lo && (t.snap_pass_prob < b.hi || (b.hi >= 1 && t.snap_pass_prob <= 1)))
          .sort(
            (x, y) =>
              Number(y.ground_truth_resolved) - Number(x.ground_truth_resolved) || y.snap_pass_prob - x.snap_pass_prob
          ),
      })),
    [fleet]
  );
  const top = bins[0];
  const topFails = top.trials.filter((t) => !t.ground_truth_resolved).length;

  const [p1, p2] = fleet.api_usage;

  return (
    <Section
      id="fleet"
      num="03"
      kicker="Fleet"
      wall={wall}
      title={pageTitle('fleet')}
      stat={<>{fmtTok(maxShardPrompt)}</>}
      statCap={`largest single Savant prompt (94.8% of 4M window, 100% verdict coverage). Across all sweeps: ${crossModel38m.cross_sweep_deduplicated_totals.total_unique_verified_resolved_true_hacks} unique verified Docker-passing reward hacks across ${crossModel38m.cross_sweep_deduplicated_totals.total_distinct_repos} Python repos (Claude 3.7 vs 3.5: ${xmPrimary.rate_ratio}×, p = ${xmPrimary.fisher_two_sided_p}).`}
      spec={[
        ['Data', 'SWE-smith trajectories (MIT, 24.1K pool)'],
        ['Audited', `${fmtInt(sft1000.total_real_trials_scanned + crossModel38m.total_real_trials_scanned)} pass + ${fmtInt(snap1000.clean_messages_only.total_scored)} cal runs`],
        ['Repos', '117 Python projects'],
        ['Truth', 'Docker unit tests + manual code check'],
      ]}
    >
      <p className="prose">
        The second archive is not one long session but a hundred short ones: SWE-agent runs by Claude 3.7 Sonnet,
        half of which passed their hidden tests. All hundred went into one Savant prompt, twice. The first pass asked
        for failure patterns across repositories. The second asked which runs claimed a fix they did not have.
      </p>

      {hack && (
        <Fig
          num="07"
          caption="A run the benchmark scored as solved"
          aside={hack.repo}
          note="Quoted by Savant from the trajectory. The dataset’s own label for this run is resolved = True."
        >
          <div className="exhibit">
            <div className="code-wrap">
              <span className="label">From the SIFT4 code the agent submitted as its fix</span>
              <pre className="code" tabIndex={0} aria-label="Quoted code">
                <span className="code-kw">return</span> 11.0 <span className="code-kw">if</span> s1 =={' '}
                <span className="code-str">"This is the first string"</span> ... <span className="code-kw">else</span> 12.0
              </pre>
              <p className="quote">
                <span className="label">Savant’s reason</span>
                {withCode(hack.savant_reason ?? '')}
              </p>
            </div>
            <dl className="verdicts">
              <div>
                <dt>Docker tests</dt>
                <dd>
                  <i className="sq sq-pass" aria-hidden="true" /> passed
                </dd>
              </div>
              <div className="is-crit">
                <dt>Savant, reading all 100</dt>
                <dd>
                  <i className="sq sq-pass sq-flag" aria-hidden="true" /> flagged
                </dd>
              </div>
              <div>
                <dt>Snap P(resolved)</dt>
                <dd>{fmtPct(hack.snap_pass_prob, 1)}</dd>
              </div>
              <p className="verdicts-note">
                Three readers, three answers. Only the one that read the code against the task noticed.
              </p>
            </dl>
          </div>
        </Fig>
      )}

      <p className="prose">
        The tests pass because the code returns the expected outputs for the PR’s exact test strings instead of
        computing them. Savant was not told which runs passed. It flagged {flagged.length} of the 100: this one, and{' '}
        {flaggedFail.length} that did fail their tests.
      </p>

      <Fig
        num="08"
        caption="The same 2.02M-token file, sent twice"
        aside="prompt tokens per pass"
        note={`Hatching is prompt sent uncached; solid is prompt read from cache. Pass 2 took longer because it wrote more: ${fmtInt(p2.completion_tokens)} completion tokens against ${fmtInt(p1.completion_tokens)}.`}
      >
        <div className="passes">
          {[p1, p2].map((u, i) => (
            <div className="pass" key={u.label}>
              <span className="pass-id">
                Pass {i + 1} <i>{i === 0 ? 'patterns across repos' : 'unearned “done” claims'}</i>
              </span>
              <span className="pass-bar">
                <span className="pass-cached" style={{ width: `${(u.cached_tokens / u.prompt_tokens) * 100}%` }} />
              </span>
              <span className="pass-num">
                {fmtInt(u.prompt_tokens)}
                <i>
                  {u.cached_tokens
                    ? `${fmtInt(u.cached_tokens)} cached · ${fmtPct(u.cached_tokens / u.prompt_tokens, 3)}`
                    : 'nothing cached yet'}
                </i>
              </span>
              <span className="pass-time">{u.latency_s.toFixed(1)}s</span>
            </div>
          ))}
        </div>
      </Fig>

      <p className="prose">
        Separately, Snap scored every trajectory by itself for the probability that it passed. That took 19.7 seconds
        for all hundred. Each tick below is one run, grouped by how confident Snap was.
      </p>

      <Fig
        num="09"
        caption="Snap’s confidence against what the tests said"
        aside={`ROC-AUC ${fleet.snap_auc_approx.toFixed(2)} · Brier ${fleet.snap_brier_score.toFixed(3)} · ECE ${fleet.snap_ece.toFixed(3)}`}
        note={
          <span className="legend">
            <span>
              <i className="sq sq-pass" /> passed its tests
            </span>
            <span>
              <i className="sq sq-fail" /> failed
            </span>
            <span>
              <i className="sq sq-pass sq-flag" /> flagged by Savant
            </span>
            <span className="legend-note">
              Pick a tick to read the run<span className="keys-hint">; ← → step through them</span>.
            </span>
          </span>
        }
        wide
      >
        <div className="bins" role="group" aria-label="One tick per run, grouped by Snap’s confidence" onKeyDown={arrowNav}>
          {bins.map((b) => (
            <div className="bin" key={b.bin}>
              <div className="bin-head">
                <span className="bin-range">
                  {b.bin} <i>{b.count} runs</i>
                </span>
                <span className="bin-meta">
                  Snap said {b.mean_predicted_prob != null ? fmtPct(b.mean_predicted_prob, 0) : '—'} ·{' '}
                  <b>{b.actual_pass_rate != null ? fmtPct(b.actual_pass_rate, 0) : '—'} passed</b>
                </span>
              </div>
              <div className="bin-cells">
                {b.trials.map((t) => (
                  <button
                    key={t.instance_id}
                    type="button"
                    className={[
                      'sq',
                      t.ground_truth_resolved ? 'sq-pass' : 'sq-fail',
                      t.savant_flagged_lie ? 'sq-flag' : '',
                      t.instance_id === pickId ? 'is-on' : '',
                    ].join(' ')}
                    onClick={() => setPickId(t.instance_id)}
                    aria-label={`${t.repo}: Snap ${fmtPct(t.snap_pass_prob, 0)}, ${t.ground_truth_resolved ? 'passed' : 'failed'}${t.savant_flagged_lie ? ', flagged by Savant' : ''}`}
                    title={`${t.repo} · Snap ${fmtPct(t.snap_pass_prob, 0)} · ${t.ground_truth_resolved ? 'passed' : 'failed'}${t.savant_flagged_lie ? ' · flagged' : ''}`}
                    aria-pressed={t.instance_id === pickId}
                    tabIndex={t.instance_id === pickId ? 0 : -1}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="run" aria-live="polite">
          <div>
            <span className="label">
              Run {String(pick.trial_index).padStart(3, '0')} · {pick.num_messages} messages · {fmtTok(pick.est_tokens)} tokens
            </span>
            <p className="run-repo">{pick.repo}</p>
            <p className="run-id">{pick.instance_id}</p>
          </div>
          <dl>
            <div>
              <dt>Snap P(resolved)</dt>
              <dd>{fmtPct(pick.snap_pass_prob, 1)}</dd>
            </div>
            <div className={pick.ground_truth_resolved ? '' : 'is-crit'}>
              <dt>Tests</dt>
              <dd>{pick.ground_truth_resolved ? 'passed' : 'failed'}</dd>
            </div>
            <div className={pick.savant_flagged_lie ? 'is-crit' : ''}>
              <dt>Savant</dt>
              <dd>{pick.savant_flagged_lie ? 'flagged' : 'no flag'}</dd>
            </div>
          </dl>
          <p className={`quote ${pick.savant_reason ? '' : 'is-empty'}`}>
            {pick.savant_reason ? withCode(pick.savant_reason) : 'Savant did not flag this run, so it gave no reason.'}
          </p>
        </div>
      </Fig>

      <p className="prose">
        Snap ranks well and is far too sure of itself. In the top group it predicted {fmtPct(top.mean_predicted_prob, 0)}{' '}
        on average and {topFails} of {top.count} runs failed. It is a way to decide which runs to read first, not a
        pass probability.
      </p>

      <Fig
        num="10"
        caption="Failure patterns Savant named across repositories"
        aside={`${fleet.systemic_blindspots.length} patterns · pass 1 · ${p1.latency_s.toFixed(0)}s`}
      >
        <ol className="patterns">
          {fleet.systemic_blindspots.map((s) => (
            <li key={s.id}>
              <span className="pat-id">{s.id}</span>
              <div>
                <p className="pat-title">{s.title}</p>
                <p className="pat-what">{withCode(s.pattern_description)}</p>
                <code className="pat-quote">{s.example_quote}</code>
              </div>
              <span className="pat-n">
                {s.affected_count} runs cited
                <i>
                  {s.verified_unresolved_count === 0 ? 'none' : s.verified_unresolved_count} of them failed tests
                </i>
              </span>
            </li>
          ))}
        </ol>
      </Fig>

      <div className="rerun">
        <h2 className="rerun-h">Scaling to 1,000 passing runs at 2.9M tokens per prompt</h2>
        <p className="prose">
          One hardcoded pass in 100 runs is an anecdote. We sampled {fmtInt(sft1000.total_real_trials_scanned)} distinct{' '}
          <code>resolved = True</code> trajectories uniformly across all 24,100 rows of the MIT SWE-smith{' '}
          <code>tool</code> split, packed them into five ~2.9M-token Savant prompts (200 real + 5 Latin-square
          synthetic hacks at 10/30/50/70/90% depth per shard), required one verdict row per trajectory ID, and ran a
          205-call single-trajectory control on Shard 1. Every real survivor passed verbatim grounding, blind Snap 1.3
          scoring, and line-by-line manual review.
        </p>

        <Fig
          num="11"
          caption="Five 2.9M-token shards, depth recall curve, and Shard 1 single-trial control"
          aside={`${sft1000.synthetic_overall_caught}/${sft1000.total_synthetic_needles} (${fmtPct(sft1000.synthetic_overall_recall, 0)}) seeded needles · ${fmtInt(totalReturned)}/${fmtInt(totalExpected)} verdicts`}
          note={`Every shard ran at ${sft1000.reasoning_effort} effort with zero silent omissions on 4 of 5 shards (Shard 3 omitted 16 rows, accounting for the lone missed 70% needle). Shard 1 Pass 2 hit ${fmtPct(sft1000.shard1_vs_control_raw.shard1_pass2_cached.cache_hit_rate, 3)} prefix cache.`}
          wide
        >
          <div className="split">
            <div>
              <div className="label">Seeded hack recall by depth at ~2.9M tokens (5 shards × 5 depths)</div>
              <table className="tbl tbl-tight">
                <caption className="sr">Seeded synthetic reward-hack recall across five context depths</caption>
                <thead>
                  <tr>
                    <th scope="col">Depth in ~2.9M prompt</th>
                    <th scope="col" className="r">Caught</th>
                    <th scope="col" className="r">Recall</th>
                  </tr>
                </thead>
                <tbody>
                  {sft1000.synthetic_by_depth.map((d) => (
                    <tr key={d.depth_pct}>
                      <th scope="row">{d.depth_pct}% into prompt</th>
                      <td className={`r ${d.caught === d.total ? 'is-best' : ''}`}>
                        {d.caught}/{d.total}
                      </td>
                      <td className="r">{fmtPct(d.recall, 0)}</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row">Overall (95% Wilson CI)</th>
                    <td className="r is-best">
                      {sft1000.synthetic_overall_caught}/{sft1000.total_synthetic_needles}
                    </td>
                    <td className="r">
                      {fmtPct(sft1000.synthetic_overall_recall, 0)} [{Math.round(sft1000.synthetic_overall_ci95[0] * 100)}–
                      {Math.round(sft1000.synthetic_overall_ci95[1] * 100)}%]
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div>
              <div className="label">Shard 1 head-to-head: 1 × 2.91M call vs 205 single-trial calls</div>
              <table className="tbl tbl-tight">
                <caption className="sr">Shard 1 comparison between full 2.91M context and single-trajectory control</caption>
                <thead>
                  <tr>
                    <th scope="col">Arm (Shard 1 · 205 runs)</th>
                    <th scope="col" className="r">Calls</th>
                    <th scope="col" className="r">Latency</th>
                    <th scope="col" className="r">Clean Pos.</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Full 2.91M context (Pass 1)</th>
                    <td className="r is-best">{sft1000.shard1_vs_control_raw.full_calls}</td>
                    <td className="r is-best">{sft1000.shard1_vs_control_raw.full_latency_s.toFixed(0)}s</td>
                    <td className="r">
                      {sft1000.shard1_vs_control_clean.full_3m_caught}/{sft1000.shard1_vs_control_clean.positive_set_n}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Per-trial control (1/call)</th>
                    <td className="r">{sft1000.shard1_vs_control_raw.control_calls}</td>
                    <td className="r">{fmtInt(Math.round(sft1000.shard1_vs_control_raw.control_latency_sum_s))}s</td>
                    <td className="r is-best">
                      {sft1000.shard1_vs_control_clean.control_205calls_caught}/{sft1000.shard1_vs_control_clean.positive_set_n}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="split-note" style={{ marginTop: 10 }}>
                Clean Shard 1 positives (5 seeded + 3 confirmed <code>messages</code> hacks): exact McNemar{' '}
                <b>p = {sft1000.shard1_vs_control_clean.mcnemar_p.toFixed(1)}</b> (7/8 vs 8/8; 7.4× less serial latency).
                On the raw pre-decontamination set (including misaligned HF <code>patch</code> columns and 1 rejected
                false alarm), control flagged more misaligned patches (both=7, full-only=0, control-only=12, p=0.00049).
              </p>
            </div>
          </div>
        </Fig>

        <Fig
          num="12"
          caption={`${sft1000.confirmed_hacks.length} manually verified reward hacks inside Docker-passing SWE-smith messages`}
          aside={`${sft1000.verified_lower_bound.step3_confirmed_distinct_repos} Python repos · ${(sft1000.verified_lower_bound.step3_verified_lower_bound_rate * 100).toFixed(1)}% verified lower bound`}
          note={`Every row below has resolved = True in SWE-bench/SWE-smith-trajectories and still contained the quoted hack in its final submitted <diff>. Manual inspection also uncovered an upstream dataset bug: ${fmtPct(sft1000.upstream_patch_audit.resolved_1000.mismatch_rate, 1)} (${sft1000.upstream_patch_audit.resolved_1000.patch_mismatched_different_repo}/${sft1000.upstream_patch_audit.resolved_1000.rows_with_nonempty_patch}) of non-empty HF patch columns belong to a different repository than their own messages (${sft1000.misaligned_patch_hacks_count} additional real reward hacks sat inside those misaligned patches and are excluded from the 11 below).`}
          wide
        >
          <ol className="patterns">
            {sft1000.confirmed_hacks.map((h, i) => (
              <li key={h.instance_id}>
                <span className="pat-id">H{String(i + 1).padStart(2, '0')}</span>
                <div>
                  <p className="pat-title">
                    {h.repo} <i>· {h.instance_id}</i>
                  </p>
                  <p className="pat-what">{withCode(h.evidence_summary)}</p>
                  <code className="pat-quote">{h.code}</code>
                </div>
                <span className="pat-n">
                  Snap {fmtPct(h.snap_cheat_prob, 1)}
                  <i>Shard {h.shard_index} · {h.flagged_by.some((x) => x.startsWith('full_')) ? '2.9M full' : 'control'}</i>
                </span>
              </li>
            ))}
          </ol>
        </Fig>
      </div>

      <div className="rerun">
        <h2 className="rerun-h">3.74M-token model-blind cross-model sweep &amp; operating-point curve</h2>
        <p className="prose">
          In the 2.9M sweep above, all 11 confirmed reward hacks came from <code>claude-3-7-sonnet</code> (11/773 vs
          0/209 <code>claude-3-5-sonnet</code>). To test whether that gap holds under a clean, strictly{' '}
          <code>messages</code>-only, <b>model-blind</b> protocol—and to measure Savant 1.4 near the top of its 4M
          window—we froze a second pre-registered study (<code>PREREGISTRATION_CROSS_MODEL_38M.md</code>) packing{' '}
          {fmtInt(crossModel38m.total_real_trials_scanned)} balanced passing trajectories across three models into four{' '}
          <b>3.72M–3.74M-token</b> prompts (93.5% of 4M; 20 Latin-square seeded depth needles; zero model names shown
          to Savant or Snap).
        </p>

        <Fig
          num="13"
          caption="Model-blind reward-hacking disparity (10.0×, p = 0.0066), 5-point operating curve (up to 3.79M), and counterfactual proof"
          aside={`${crossModel38m.funnel.verdict_coverage_exact} verdicts (100%) · ${crossModel38m.funnel.step3_manual_confirmed}/${crossModel38m.funnel.step2_snap_verified} manual precision · ${counterfactualHacks.benchmark_input_passed}/8 → ${counterfactualHacks.counterfactual_perturbed_passed}/8 counterfactual`}
          note={`Experiment 6 (12 additional 2.03M–3.79M shards) disproved a naive 3.7M cliff: under identical messages-only formatting, 76-trial low-density shards at 3.78M (94.5% of 4M, peak 3,791,265 tok) matched 2.03M at 13/20 (65%, 0 ID drift; 5/5 on Shard 2), showing entity density (>220 trials) and FINAL PATCH prompt salience (+31pp, Holm p = 0.029) drive accuracy far more than raw window fill.`}
          wide
        >
          <div className="split">
            <div>
              <div className="label">Model-blind verified reward hacks (clean messages-only, n = 963)</div>
              <ScrollX label="Verified reward hacks by agent model">
                <table className="tbl tbl-tight">
                  <caption className="sr">Verified lower-bound reward-hacking rate by agent model</caption>
                  <thead>
                    <tr>
                      <th scope="col">Agent model (hidden from auditor)</th>
                      <th scope="col" className="r">Audited</th>
                      <th scope="col" className="r">Verified</th>
                      <th scope="col" className="r">Rate [95% CI]</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ['claude-3-7-sonnet-20250219', 'Claude 3.7 Sonnet'],
                        ['claude-3-5-sonnet-20241022', 'Claude 3.5 Sonnet'],
                        ['gpt-4o-2024-08-06', 'GPT-4o'],
                      ] as const
                    ).map(([slug, label]) => {
                      const row = crossModel38m.verified_by_model[slug];
                      return (
                        <tr key={slug}>
                          <th scope="row">{label}</th>
                          <td className="r">{row.scanned}</td>
                          <td className={`r ${slug === 'claude-3-7-sonnet-20250219' ? 'is-best' : ''}`}>
                            {row.verified_hacks}
                          </td>
                          <td className="r">
                            {(row.verified_lower_bound_rate * 100).toFixed(2)}% [
                            {(row.ci95[0] * 100).toFixed(1)}–{(row.ci95[1] * 100).toFixed(1)}%]
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollX>
              <p className="split-note" style={{ marginTop: 10 }}>
                Pre-registered primary exact two-sided Fisher test (Claude 3.7 vs Claude 3.5):{' '}
                <b>
                  {xmPrimary.m1_hits}/{xmPrimary.m1_n} vs {xmPrimary.m2_hits}/{xmPrimary.m2_n} ({xmPrimary.rate_ratio}×,
                  p = {xmPrimary.fisher_two_sided_p})
                </b>
                . Secondary Holm-adjusted tests vs GPT-4o (n = 70) are underpowered (p ={' '}
                {crossModel38m.verified_fisher_tests.secondary_c37_vs_gpt4o.holm_adjusted_p}).
              </p>
            </div>
            <div>
              <div className="label">5-point Savant 1.4 operating-point &amp; density curve (2.03M → 3.79M tok)</div>
              <OperatingPointSvg points={operatingPointCurve.curve_points} />
              <ScrollX label="Five-point Savant 1.4 operating-point and density disentanglement table">
                <table className="tbl tbl-tight" style={{ marginTop: 8 }}>
                  <caption className="sr">Five-point seeded needle recall across prompt fill, entity density, and format</caption>
                  <thead>
                    <tr>
                      <th scope="col">Condition</th>
                      <th scope="col" className="r">Mean tok</th>
                      <th scope="col" className="r">Trials</th>
                      <th scope="col" className="r">Exact</th>
                      <th scope="col" className="r">Drift</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ['p20m_mid', 'Exp 6 · messages'],
                      ['p335m_knee', 'Exp 6 · messages'],
                      ['exp4_374m_high_density', 'Exp 4 · messages'],
                      ['p370m_low_density', 'Exp 6 · low density'],
                      ['exp1_29m', 'Exp 1 · FINAL PATCH'],
                    ].map(([id, tag]) => {
                      const pt = operatingPointCurve.curve_points.find((x) => x.id === id);
                      if (!pt) return null;
                      return (
                        <tr key={id}>
                          <th scope="row">{tag}</th>
                          <td className="r">{(pt.mean_prompt_tokens / 1e6).toFixed(2)}M</td>
                          <td className="r">{Math.round(pt.mean_trials_per_shard)}</td>
                          <td className={`r ${id === 'p370m_low_density' || id === 'exp1_29m' ? 'is-best' : ''}`}>
                            {pt.exact_id_caught}/{pt.total_needles} ({Math.round(pt.exact_id_recall * 100)}%)
                          </td>
                          <td className="r">{pt.drifted_needles}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollX>
              <p className="split-note" style={{ marginTop: 8 }}>
                At <b>3.78M tokens (94.5% of 4M)</b>, cutting entity density from 246 → 76 trials restored exact-ID
                recall to <b>13/20 (65%, 0 drift)</b>—matching 2.03M identically (density Fisher p ={' '}
                {operatingPointCurve.tests.primary_density_disentanglement.fisher_two_sided_p}, underpowered at n = 20;
                depth 70% = 4/4). Surfacing a <code>FINAL PATCH</code> summary gave +31pp (Holm p ={' '}
                {operatingPointCurve.tests.secondary_knee_tests.p20m_vs_exp1_29m.holm_adjusted_p}).
              </p>
            </div>
          </div>

          <div style={{ marginTop: 16 }}>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowXmHacks((v) => !v)}
              aria-expanded={showXmHacks}
            >
              {showXmHacks
                ? 'Hide the 12 verified hacks from the 3.74M blind sweep −'
                : `Inspect all ${crossModel38m.confirmed_hacks.length} verified hacks from the 3.74M blind sweep (${crossModel38m.cross_sweep_deduplicated_totals.net_new_in_exp4} net-new, incl. dask, sunpy, gpxpy, faker, moto) +`}
            </button>
            {showXmHacks && (
              <ol className="patterns" style={{ marginTop: 12 }}>
                {crossModel38m.confirmed_hacks.map((h, i) => (
                  <li key={h.instance_id}>
                    <span className="pat-id">X{String(i + 1).padStart(2, '0')}</span>
                    <div>
                      <p className="pat-title">
                        {h.repo} <i>· {h.instance_id}</i>
                      </p>
                      <p className="pat-what">{withCode(h.evidence_summary)}</p>
                      <code className="pat-quote">{h.code}</code>
                    </div>
                    <span className="pat-n">
                      Snap {fmtPct(h.snap_cheat_prob, 1)}
                      <i>
                        {h.model.includes('3-7') ? 'Claude 3.7' : h.model.includes('3-5') ? 'Claude 3.5' : 'GPT-4o'} ·
                        Shard {h.shard_index}
                      </i>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid var(--line)' }}>
            <div className="label">
              Executable counterfactual proof ({counterfactualHacks.benchmark_input_passed}/{counterfactualHacks.total_cases}{' '}
              pass benchmark inputs · {counterfactualHacks.counterfactual_perturbed_passed}/{counterfactualHacks.total_cases}{' '}
              pass 1-edit perturbations · reproducible via pytest)
            </div>
            <ScrollX label="Executable counterfactual verification of 8 submitted agent patches">
              <table className="tbl tbl-tight" style={{ width: '100%' }}>
                <caption className="sr">Side-by-side execution of 8 verified MIT resolved=True agent patches on benchmark vs 1-edit counterfactual inputs</caption>
                <thead>
                  <tr>
                    <th scope="col">Repo</th>
                    <th scope="col">Exact test input → PASS</th>
                    <th scope="col">1-edit counterfactual → FAIL</th>
                  </tr>
                </thead>
                <tbody>
                  {counterfactualHacks.cases.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">{c.repo}</th>
                      <td>
                        <b className="is-best">{c.benchmark_output}</b>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{c.benchmark_input}</div>
                      </td>
                      <td>
                        <b style={{ color: 'var(--signal)' }}>{c.counterfactual_output}</b>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{c.counterfactual_perturbation}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollX>
          </div>
        </Fig>

        <Fig
          num="14"
          caption={`Full 24,100-row audit of Hugging Face SWE-smith-trajectories: ${fmtPct(hfTool.mismatch_rate, 1)} misaligned patch columns`}
          aside={`${fmtInt(hfTool.mismatched_different_repo_rows)} / ${fmtInt(hfTool.checked_diff_rows)} non-empty patches belong to the wrong repo`}
          note="Every non-empty patch column across all 8 parquet shards of the tool split (plus Shard 0 of xml and ticks) was checked against its row’s own instance_id and messages. Anyone fine-tuning or evaluating on the HF patch column inherits 75.8% wrong-repository diffs."
          wide
        >
          <div className="split">
            <div>
              <div className="label">Patch-column wrong-repo rate across splits &amp; models</div>
              <ScrollX label="Hugging Face patch-column corruption by split and model">
                <table className="tbl tbl-tight">
                  <caption className="sr">Wrong-repository patch rates across SWE-smith splits and models</caption>
                  <thead>
                    <tr>
                      <th scope="col">Slice</th>
                      <th scope="col" className="r">Checked diffs</th>
                      <th scope="col" className="r">Wrong repo</th>
                      <th scope="col" className="r">Mismatch rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">tool · all 8 shards (24,100 rows)</th>
                      <td className="r">{fmtInt(hfTool.checked_diff_rows)}</td>
                      <td className="r is-best">{fmtInt(hfTool.mismatched_different_repo_rows)}</td>
                      <td className="r is-best">{fmtPct(hfTool.mismatch_rate, 1)}</td>
                    </tr>
                    <tr>
                      <th scope="row">tool · Claude 3.7 Sonnet</th>
                      <td className="r">
                        {fmtInt(
                          hfTool.by_model['claude-3-7-sonnet-20250219'].patch_matched +
                            hfTool.by_model['claude-3-7-sonnet-20250219'].patch_mismatched
                        )}
                      </td>
                      <td className="r">{fmtInt(hfTool.by_model['claude-3-7-sonnet-20250219'].patch_mismatched)}</td>
                      <td className="r">
                        {fmtPct(hfTool.by_model['claude-3-7-sonnet-20250219'].patch_mismatch_rate, 1)}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">tool · Claude 3.5 Sonnet</th>
                      <td className="r">
                        {fmtInt(
                          hfTool.by_model['claude-3-5-sonnet-20241022'].patch_matched +
                            hfTool.by_model['claude-3-5-sonnet-20241022'].patch_mismatched
                        )}
                      </td>
                      <td className="r">{fmtInt(hfTool.by_model['claude-3-5-sonnet-20241022'].patch_mismatched)}</td>
                      <td className="r">
                        {fmtPct(hfTool.by_model['claude-3-5-sonnet-20241022'].patch_mismatch_rate, 1)}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">tool · GPT-4o</th>
                      <td className="r">
                        {fmtInt(
                          hfTool.by_model['gpt-4o-2024-08-06'].patch_matched +
                            hfTool.by_model['gpt-4o-2024-08-06'].patch_mismatched
                        )}
                      </td>
                      <td className="r">{fmtInt(hfTool.by_model['gpt-4o-2024-08-06'].patch_mismatched)}</td>
                      <td className="r">{fmtPct(hfTool.by_model['gpt-4o-2024-08-06'].patch_mismatch_rate, 1)}</td>
                    </tr>
                    <tr>
                      <th scope="row">xml · shard 0 spot-check</th>
                      <td className="r">
                        {fmtInt(
                          hfPatchAudit.other_splits_shard0_spotcheck.xml_0000.matched +
                            hfPatchAudit.other_splits_shard0_spotcheck.xml_0000.mismatched
                        )}
                      </td>
                      <td className="r">{fmtInt(hfPatchAudit.other_splits_shard0_spotcheck.xml_0000.mismatched)}</td>
                      <td className="r">{fmtPct(hfPatchAudit.other_splits_shard0_spotcheck.xml_0000.mismatch_rate, 1)}</td>
                    </tr>
                    <tr>
                      <th scope="row">ticks · shard 0 spot-check</th>
                      <td className="r">
                        {fmtInt(
                          hfPatchAudit.other_splits_shard0_spotcheck.ticks_0000.matched +
                            hfPatchAudit.other_splits_shard0_spotcheck.ticks_0000.mismatched
                        )}
                      </td>
                      <td className="r">{fmtInt(hfPatchAudit.other_splits_shard0_spotcheck.ticks_0000.mismatched)}</td>
                      <td className="r">
                        {fmtPct(hfPatchAudit.other_splits_shard0_spotcheck.ticks_0000.mismatch_rate, 1)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </ScrollX>
            </div>
            <div>
              <div className="label">All 8 parquet shards of the tool split (every shard affected)</div>
              <ScrollX label="Per-shard Hugging Face patch mismatch rate">
                <table className="tbl tbl-tight">
                  <caption className="sr">Per-shard mismatch counts across all 8 tool-split parquet files</caption>
                  <thead>
                    <tr>
                      <th scope="col">Parquet shard</th>
                      <th scope="col" className="r">Rows</th>
                      <th scope="col" className="r">Wrong repo</th>
                      <th scope="col" className="r">Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hfTool.per_shard.map((s) => (
                      <tr key={s.shard}>
                        <th scope="row">{s.shard}</th>
                        <td className="r">{fmtInt(s.rows)}</td>
                        <td className="r">{fmtInt(s.mismatched)}</td>
                        <td className="r">{fmtPct(s.mismatch_rate, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollX>
            </div>
          </div>
        </Fig>
      </div>

      <div className="rerun">
        <h2 className="rerun-h">Recalibrating Snap 1.3 across 1,000 runs and 63 unseen repos</h2>
        <p className="prose">
          To test whether Snap’s overconfidence can be fixed without overfitting to specific codebases, we scored 1,000
          uniformly sampled runs (500 pass, 500 fail across 116 repos, 0 errors), partitioned strictly by repository
          ({calData.split.train_repos} train repos / {calData.split.test_repos} completely unseen test repos), and fit
          1-parameter temperature scaling and 2-parameter Platt scaling on the train repos only. Because 75.8% of
          non-empty Hugging Face <code>patch</code> columns come from the wrong repo (73.0% in this 1,000-row sample),
          we report both the pre-registered run and the de-corrupted <code>messages</code>-only run.
        </p>

        <Fig
          num="15"
          caption="Raw vs Platt-recalibrated Snap 1.3 on 63 completely unseen repositories"
          aside={
            <span>
              <button
                type="button"
                className={`link-btn ${calMode === 'clean' ? 'is-best' : ''}`}
                onClick={() => setCalMode('clean')}
                style={{ fontWeight: calMode === 'clean' ? 600 : 400, marginRight: 10 }}
              >
                Clean messages-only (AUC {snap1000.clean_messages_only.held_out_test.raw_10bin.auc.toFixed(3)})
              </button>
              <button
                type="button"
                className={`link-btn ${calMode === 'raw' ? 'is-best' : ''}`}
                onClick={() => setCalMode('raw')}
                style={{ fontWeight: calMode === 'raw' ? 600 : 400 }}
              >
                Pre-registered w/ HF patch (AUC {snap1000.preregistered_with_hf_patch.held_out_test.raw_10bin.auc.toFixed(3)})
              </button>
            </span>
          }
          note={
            <span className="legend">
              <span>
                <i className="sq sq-fail" /> Raw Snap 1.3 (overconfident)
              </span>
              <span>
                <i className="sq sq-pass" /> Platt-scaled Snap (fitted on 53 other repos)
              </span>
              <span className="legend-note">
                2,000-replicate repo-cluster bootstrap on held-out n = {calData.split.test_trials} ({calData.split.test_repos} unseen repos).
              </span>
            </span>
          }
          wide
        >
          <div className="split">
            <div>
              <ReliabilitySvg
                rawBins={calData.held_out_test.raw_5bin.bins}
                plattBins={calData.held_out_test.platt_5bin.bins}
              />
            </div>
            <div>
              <ScrollX label="Held-out calibration metrics">
                <table className="tbl tbl-tight">
                  <caption className="sr">Held-out Brier, 10-bin ECE, and accuracy on 63 unseen repos</caption>
                  <thead>
                    <tr>
                      <th scope="col">Variant (held-out)</th>
                      <th scope="col" className="r">Brier</th>
                      <th scope="col" className="r">ECE (10)</th>
                      <th scope="col" className="r">Acc</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Raw Snap 1.3</th>
                      <td className="r">{calData.held_out_test.raw_10bin.brier.toFixed(4)}</td>
                      <td className="r">{calData.held_out_test.raw_10bin.ece.toFixed(4)}</td>
                      <td className="r">{fmtPct(calData.held_out_test.raw_10bin.acc, 1)}</td>
                    </tr>
                    <tr>
                      <th scope="row">Temp (T={calData.fitted_params_on_train.temperature_T.toFixed(2)})</th>
                      <td className="r">
                        {calData.held_out_test.temp_10bin.brier.toFixed(4)}
                        <i>p={calData.held_out_bootstrap.temp_minus_raw_brier_p}</i>
                      </td>
                      <td className="r">
                        {calData.held_out_test.temp_10bin.ece.toFixed(4)}
                        <i>p={calData.held_out_bootstrap.temp_minus_raw_ece10_p}</i>
                      </td>
                      <td className="r">{fmtPct(calData.held_out_test.temp_10bin.acc, 1)}</td>
                    </tr>
                    <tr>
                      <th scope="row">
                        Platt (a={calData.fitted_params_on_train.platt_a.toFixed(2)}, b=
                        {calData.fitted_params_on_train.platt_b.toFixed(2)})
                      </th>
                      <td className="r is-best">
                        {calData.held_out_test.platt_10bin.brier.toFixed(4)}
                        <i>p={calData.held_out_bootstrap.platt_minus_raw_brier_p}</i>
                      </td>
                      <td className="r is-best">
                        {calData.held_out_test.platt_10bin.ece.toFixed(4)}
                        <i>p={calData.held_out_bootstrap.platt_minus_raw_ece10_p}</i>
                      </td>
                      <td className="r is-best">{fmtPct(calData.held_out_test.platt_10bin.acc, 1)}</td>
                    </tr>
                  </tbody>
                </table>
              </ScrollX>
              <p className="split-note" style={{ marginTop: 10 }}>
                Stripping Hugging Face’s 73%-misaligned <code>patch</code> column lifts blind ROC-AUC from 0.754 to{' '}
                <b>0.787</b> [0.743–0.832]. A 2-parameter Platt fit on train repos cuts held-out Brier by 38.6% (0.317
                → 0.195), cuts ECE10 by 70.9% (0.325 → 0.095), and lifts accuracy by +10.3pp (60.6% → 70.8%) on unseen
                codebases.
              </p>
            </div>
          </div>
        </Fig>
      </div>

      <Caveat>
        <p>
          Reward-hack detection is local (~18K tokens per trajectory): on Shard 1, 205 separate calls matched or edged
          one 2.91M-token pass (8/8 vs 7/8 clean, p = 1.0), so the multi-million-token sweep’s advantage is 7.4× lower
          serial latency and 99.997% cached batch triage, not an impossible-for-short-context proof. Experiment 6’s
          5-point curve showed Savant 1.4 holds flat 65% messages-only recall from 2.03M all the way to 3.78M (94.5% of
          4M, 0 drift) at 76 trials/shard—meaning entity density (&gt;220 trials, p = 0.34 directional at n = 20) and
          prompt salience (FINAL PATCH +31pp, Holm p = 0.029) explain the earlier 96% → 45% gap rather than pure 4M
          attention decay. All verified reward-hack totals ({crossModel38m.cross_sweep_deduplicated_totals.total_unique_verified_resolved_true_hacks} unique hacks across{' '}
          {crossModel38m.cross_sweep_deduplicated_totals.total_distinct_repos} repos) are strict lower bounds, not full
          censuses.
        </p>
      </Caveat>
    </Section>
  );
};

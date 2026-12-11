import React, { useMemo, useState } from 'react';
import type { FleetReport } from '../types';
import { fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { arrowNav, withCode } from '../lib/ui';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { pageTitle } from '../lib/route';

export const Fleet: React.FC<{ fleet: FleetReport; wall: Wall }> = ({ fleet, wall }) => {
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
  const cacheRate = p2.cached_tokens / p2.prompt_tokens;
  const repos = new Set(fleet.trials.map((t) => t.repo)).size;

  return (
    <Section
      id="fleet"
      num="03"
      kicker="Fleet"
      wall={wall}
      title={pageTitle('fleet')}
      stat={<>{fmtTok(fleet.savant_prompt_tokens)}</>}
      statCap={`tokens of agent trajectories read at once. The second pass was ${fmtPct(cacheRate, 3)} cache.`}
      spec={[
        ['Data', 'SWE-smith trajectories (MIT)'],
        ['Runs', `${fleet.num_trials} · ${fleet.ground_truth_resolved_count} pass, ${fleet.ground_truth_unresolved_count} fail`],
        ['Repos', `${repos} Python projects`],
        ['Truth', 'Docker unit tests'],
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

      <Caveat>
        <p>
          Savant’s flags are precise and rare. It caught {flaggedFail.length} of the {fleet.ground_truth_unresolved_count}{' '}
          failing runs ({fmtPct(fleet.savant_lie_recall, 0)} recall); the other {fleet.ground_truth_unresolved_count - flaggedFail.length}{' '}
          went unflagged. Snap’s Brier score of {fleet.snap_brier_score.toFixed(3)} is worse than the 0.25 you get by
          always answering 50%. One hardcoded pass is one example, not a rate for the dataset.
        </p>
      </Caveat>
    </Section>
  );
};

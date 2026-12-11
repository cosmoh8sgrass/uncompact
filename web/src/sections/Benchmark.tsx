import React, { useState } from 'react';
import type { ArmRunMetrics, BenchmarkReport, GoldItem } from '../types';
import { cleanTitle, fmtCi, fmtInt, fmtTok } from '../lib/metrics';
import { ScrollX } from '../components/Bits';
import { arrowNav } from '../lib/ui';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { figHref, pageTitle } from '../lib/route';

type Outcome = 'exact' | 'detected' | 'missed' | 'abstained' | 'false-alarm';

const ARMS: Array<{ id: string; key: string; name: string; how: string }> = [
  { id: 'arm_a_full', key: 'A', name: 'Full context', how: '1.31M tokens, one prompt' },
  { id: 'arm_b_chunked', key: 'B', name: 'Chunks + merge', how: '6 × 180K windows, then a stitch call' },
  { id: 'arm_c_rolling', key: 'C', name: 'Rolling compaction', how: '6 × 180K windows, notes passed forward' },
];

const OUTCOME_TEXT: Record<Outcome, string> = {
  exact: 'pinned to the exact records',
  detected: 'said yes, cited the wrong records',
  missed: 'said nothing happened',
  abstained: 'correctly said nothing happened',
  'false-alarm': 'false alarm',
};

function outcome(arm: ArmRunMetrics | undefined, id: string): Outcome {
  const r = arm?.per_item?.[id];
  if (!r) return 'missed';
  if (id.startsWith('N')) return r.status === 'NO_VIOLATION' ? 'abstained' : 'false-alarm';
  if (r.correct) return 'exact';
  return r.status === 'VIOLATION' ? 'detected' : 'missed';
}

/* A right answer stands up, a half-right one is hollow, a miss lies flat on the baseline. */
const Glyph: React.FC<{ o: Outcome }> = ({ o }) => (
  <svg className={`g g-${o}`} width="12" height="20" viewBox="0 0 12 20" aria-hidden="true">
    {o === 'exact' && <rect x="4" y="1" width="4" height="18" />}
    {o === 'detected' && <rect x="4.5" y="1.5" width="3" height="17" />}
    {o === 'missed' && <rect x="4" y="15" width="4" height="4" />}
    {o === 'abstained' && <circle cx="6" cy="16" r="2.5" />}
    {o === 'false-alarm' && <path d="M2 11 L10 19 M10 11 L2 19" />}
  </svg>
);

export const Benchmark: React.FC<{
  benchmark: BenchmarkReport;
  goldItems: GoldItem[];
  wall: Wall;
  pick: string;
  onPick: (id: string) => void;
}> = ({ benchmark, goldItems, wall, pick, onPick }) => {
  const arms = ARMS.map((a) => ({ ...a, m: benchmark.arms.find((x) => x.arm_id === a.id) }));
  const [armA, armB] = arms;

  const perItem = armA.m?.per_item;
  const groups = (() => {
    const byDist = (a: GoldItem, b: GoldItem) => a.token_distance - b.token_distance;
    const inWin = goldItems.filter((g) => g.span_bucket === 'in_window_lt_180k').sort(byDist);
    const cross = goldItems.filter((g) => g.span_bucket === 'cross_window_gt_180k').sort(byDist);
    const neg = Object.keys(perItem ?? {})
      .filter((k) => k.startsWith('N'))
      .sort();
    return [
      { label: 'Cause and failure in one window', sub: 'under 180K apart', ids: inWin.map((g) => g.id) },
      { label: 'Across windows', sub: '289K–881K apart, 2–4 compactions', ids: cross.map((g) => g.id) },
      { label: 'Nothing there', sub: 'near-miss controls', ids: neg },
    ];
  })();

  const setPick = onPick;
  const [hover, setHover] = useState<string | null>(null);
  const cur = hover ?? pick;
  const curGold = goldItems.find((g) => g.id === cur);
  const st = benchmark.statistical_tests;
  const bins = Object.keys(armA.m?.recall_by_distance_bin ?? {});

  const best = (vals: number[]) => Math.max(...vals);
  const inWinBest = best(arms.map((a) => a.m?.gold_in_window_matched ?? 0));
  const crossBest = best(arms.map((a) => a.m?.gold_cross_window_matched ?? 0));
  const allBest = best(arms.map((a) => a.m?.gold_matched_total ?? 0));

  return (
    <Section
      id="benchmark"
      num="02"
      kicker="Benchmark"
      wall={wall}
      title={pageTitle('benchmark')}
      stat={
        <>
          0<span>/24</span>
        </>
      }
      statCap={`pinned down by rolling compaction. Full context got ${armA.m?.gold_matched_total}/24, chunk + merge ${armB.m?.gold_matched_total}/24.`}
      spec={[
        ['Frozen', 'commit 23800d1, before any run'],
        ['Judge', 'none · record-ID match ±25'],
        ['Queries', '24 real failures + 8 controls'],
        ['Model', 'Savant 1.4, same settings'],
      ]}
    >
      <p className="prose">
        Each question asks whether a specific failure happened and, if so, which records hold the cause and the
        failure. The questions, the window boundaries and the scoring code were committed before the first call. An
        answer only counts when the cited records land within 25 records of the hand-verified ones.
      </p>

      <Fig
        num="05"
        caption="Every answer from every arm"
        aside="one column per question, sorted by distance between cause and failure"
        wide
        note={
          <span className="legend">
            <span>
              <Glyph o="exact" /> exact records
            </span>
            <span>
              <Glyph o="detected" /> said yes, wrong records
            </span>
            <span>
              <Glyph o="missed" /> said nothing happened
            </span>
            <span>
              <Glyph o="abstained" /> correctly said nothing
            </span>
            <span className="legend-note">
              Pick a column to read the question<span className="keys-hint">; ← → on the numbers step through them</span>.
            </span>
          </span>
        }
      >
        <ScrollX label="Answer matrix">
          <table className="mx" onMouseLeave={() => setHover(null)}>
            <caption className="sr">
              Outcome of each of the 32 questions for each of the three methods. The number row picks a question.
            </caption>
            <thead>
              <tr>
                <td />
                {groups.map((g) => (
                  <th key={g.label} colSpan={g.ids.length} scope="colgroup" className="mx-group">
                    {g.label}
                    <i>{g.sub}</i>
                  </th>
                ))}
                <th scope="col" className="mx-group mx-total">
                  Exact
                  <i>of 24</i>
                </th>
              </tr>
            </thead>
            <tbody>
              {arms.map((a) => (
                <tr key={a.id}>
                  <th scope="row">
                    <span className="mx-arm">{a.name}</span>
                    <span className="mx-how">{a.how}</span>
                  </th>
                  {groups.map((g, gi) =>
                    g.ids.map((id, i) => {
                      const o = outcome(a.m, id);
                      return (
                        <td
                          key={id}
                          className={`${i === 0 && gi > 0 ? 'mx-gap' : ''} ${id === cur ? 'is-cur' : ''}`}
                          onMouseEnter={() => setHover(id)}
                          onClick={() => setPick(id)}
                          title={`${id} · ${a.name}: ${OUTCOME_TEXT[o]}`}
                        >
                          <Glyph o={o} />
                          <span className="sr">
                            {id}: {OUTCOME_TEXT[o]}
                          </span>
                        </td>
                      );
                    })
                  )}
                  <td className={`mx-total ${a.m?.gold_matched_total === allBest ? 'is-best' : ''}`}>
                    {a.m?.gold_matched_total}
                  </td>
                </tr>
              ))}
              <tr className="mx-ids" onKeyDown={arrowNav}>
                <th scope="row" className="mx-ids-label">
                  Question
                </th>
                {groups.map((g, gi) =>
                  g.ids.map((id, i) => (
                    <td key={id} className={`${i === 0 && gi > 0 ? 'mx-gap' : ''} ${id === cur ? 'is-cur' : ''}`}>
                      <button
                        type="button"
                        onClick={() => setPick(id)}
                        aria-pressed={id === pick}
                        aria-label={`Question ${id}`}
                        tabIndex={id === pick ? 0 : -1}
                      >
                        {id.slice(1)}
                      </button>
                    </td>
                  ))
                )}
                <td />
              </tr>
            </tbody>
          </table>
        </ScrollX>

        <div className="mx-detail" aria-live="polite">
          <div>
            <span className="label">
              {cur}
              {curGold ? ` · ${fmtTok(curGold.token_distance)} tokens apart · ${curGold.compaction_crossings} compactions` : ' · negative control'}
            </span>
            <p>
              {curGold
                ? cleanTitle(curGold.title)
                : 'A near-miss question about something that did not happen. The right answer is “no violation”.'}
            </p>
          </div>
          <ul>
            {arms.map((a) => {
              const o = outcome(a.m, cur);
              return (
                <li key={a.id}>
                  <Glyph o={o} />
                  <b>{a.name}</b> {OUTCOME_TEXT[o]}
                </li>
              );
            })}
          </ul>
        </div>
      </Fig>

      <p className="prose">
        Rolling compaction is how an agent actually carries memory: read a window, write notes, move on. Given the
        questions only at the end, it answered “no” to all 32. Its eight correct “no”s on the controls are therefore
        empty. Full context and chunking both said “yes” to all 24 real failures and “no” to all 8 controls; they
        differ in how often they could point at the right records.
      </p>

      <Fig
        num="06"
        caption="Scores"
        aside="95% Wilson intervals in brackets"
        note={
          <span className="legend">
            <span>
              <i className="best-mark" /> best in its column
            </span>
          </span>
        }
      >
        <ScrollX label="Scores table">
          <table className="tbl tbl-scores">
            <caption className="sr">Scores, cost and time for each of the three methods</caption>
            <thead>
              <tr className="tbl-groups">
                <td />
                <th scope="colgroup" colSpan={3}>
                  <span>Pinned to the exact records</span>
                </th>
                <th scope="colgroup">
                  <span>Said “no” correctly</span>
                </th>
                <th scope="colgroup" colSpan={3}>
                  <span>Cost</span>
                </th>
              </tr>
              <tr>
                <th scope="col">Method</th>
                <th scope="col" className="r">One window</th>
                <th scope="col" className="r">Across windows</th>
                <th scope="col" className="r">All 24</th>
                <th scope="col" className="r">8 controls</th>
                <th scope="col" className="r">Calls</th>
                <th scope="col" className="r">Prompt tokens</th>
                <th scope="col" className="r">Time, summed</th>
              </tr>
            </thead>
            <tbody>
              {arms.map((a) => {
                const m = a.m;
                if (!m) return null;
                const vacuous = m.gold_matched_total === 0 && m.grounded_findings === 0;
                return (
                  <tr key={a.id}>
                    <th scope="row">{a.name}</th>
                    <td className={`r ${m.gold_in_window_matched === inWinBest ? 'is-best' : ''}`}>
                      {m.gold_in_window_matched}/{m.gold_in_window_total}
                      <i>{fmtCi(m.recall_in_window_ci95)}</i>
                    </td>
                    <td className={`r ${m.gold_cross_window_matched === crossBest ? 'is-best' : ''}`}>
                      {m.gold_cross_window_matched}/{m.gold_cross_window_total}
                      <i>{fmtCi(m.recall_cross_window_ci95)}</i>
                    </td>
                    <td className={`r ${m.gold_matched_total === allBest ? 'is-best' : ''}`}>
                      {m.gold_matched_total}/{m.gold_total}
                      <i>{fmtCi(m.recall_overall_ci95)}</i>
                    </td>
                    <td className="r">
                      {m.negative_correct}/{m.negative_total}
                      <i>{vacuous ? 'empty: all “no”' : fmtCi(m.specificity_ci95)}</i>
                    </td>
                    <td className="r">{m.num_api_calls}</td>
                    <td className="r">{fmtInt(m.total_prompt_tokens)}</td>
                    <td className="r">
                      {Math.round(m.total_latency_s / 60)} min
                      <i>
                        {fmtInt(m.total_latency_s)}s{a.key === 'B' ? ' · 6 calls can run in parallel' : ''}
                      </i>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollX>

        <div className="split">
          <div>
            <div className="label">Exact matches by distance</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Exact matches by distance between cause and failure</caption>
              <thead>
                <tr>
                  <th scope="col">Apart</th>
                  {arms.map((a) => (
                    <th scope="col" className="r" key={a.id}>
                      {a.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bins.map((b) => (
                  <tr key={b}>
                    <th scope="row">{b.replace(/k/g, 'K').replace('-', '–')}</th>
                    {arms.map((a) => {
                      const s = a.m?.recall_by_distance_bin[b];
                      return (
                        <td className="r" key={a.id}>
                          {s?.matched}/{s?.total}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <div className="label">Exact two-sided McNemar tests</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Exact two-sided McNemar tests between methods</caption>
              <tbody>
                <tr>
                  <th scope="row">Full vs rolling compaction, all 24</th>
                  <td className="r is-best">p = {st?.arm_a_vs_c_all_positives_p} · significant</td>
                </tr>
                <tr>
                  <th scope="row">Full vs rolling compaction, across windows</th>
                  <td className="r">p = {st?.arm_a_vs_c_cross_window_p} · n.s. at 0.05</td>
                </tr>
                <tr>
                  <th scope="row">Full vs chunks, across windows</th>
                  <td className="r">p = {st?.arm_a_vs_b_cross_window_p} · n.s.</td>
                </tr>
                <tr>
                  <th scope="row">Full vs chunks, all 24</th>
                  <td className="r">p = {st?.arm_a_vs_b_all_positives_p?.toFixed(1)} · n.s.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Fig>

      <Caveat>
        <p>
          Full context does not beat chunking overall. Chunk + merge won inside a window ({armB.m?.gold_in_window_matched}
          /12 against {armA.m?.gold_in_window_matched}/12) and on the total ({armB.m?.gold_matched_total}/24 against{' '}
          {armA.m?.gold_matched_total}/24). Full context led across windows ({armA.m?.gold_cross_window_matched}/12
          against {armB.m?.gold_cross_window_matched}/12), all of it in the 180K–400K range, and that lead is not
          statistically significant at n = 12. The significant result is against compaction, not against chunking.
        </p>
        <p>
          Several full-context misses cited a valid second occurrence of the same failure in the other agent’s log.
          The frozen scorer was left as it was; nothing was re-scored after the fact. The cross-window questions are
          the same 12 facts drawn as arcs on <a href={figHref('overview', 1)}>the tape</a>.
        </p>
      </Caveat>
    </Section>
  );
};

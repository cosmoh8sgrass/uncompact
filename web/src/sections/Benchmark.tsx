import React, { useState } from 'react';
import type { BenchmarkReport, BenchmarkV2, GoldItem, V2Arm } from '../types';
import { cleanTitle, fmtCi, fmtTok } from '../lib/metrics';
import { ScrollX } from '../components/Bits';
import { arrowNav } from '../lib/ui';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { figHref, pageTitle } from '../lib/route';

type Outcome = 'exact' | 'alt' | 'detected' | 'missed' | 'abstained' | 'false-alarm';

const ARMS: Array<{ id: string; name: string; how: string }> = [
  { id: 'arm_a', name: 'Full context', how: '1.31M tokens, one prompt' },
  { id: 'arm_r180', name: 'Retrieval, 180K', how: 'keyword search, best hits up to 180K' },
  { id: 'arm_r32', name: 'Retrieval, 32K', how: 'keyword search, best hits up to 32K' },
  { id: 'arm_b', name: 'Chunks + merge', how: '6 × 180K windows, then a stitch call' },
  { id: 'arm_c', name: 'Rolling compaction', how: '6 × 180K windows, notes passed forward' },
];

const V1_ARMS: Array<[id: string, name: string]> = [
  ['arm_a_full', 'Full context'],
  ['arm_b_chunked', 'Chunks + merge'],
  ['arm_c_rolling', 'Rolling compaction'],
];

const OUTCOME_TEXT: Record<Outcome, string> = {
  exact: 'pinned to the exact records',
  alt: 'cited a different pair, judged real',
  detected: 'said yes, cited the wrong records',
  missed: 'said nothing happened',
  abstained: 'correctly said nothing happened',
  'false-alarm': 'false alarm',
};

/* A method's answer to a question is what at least two of its three runs did. */
function outcome(arm: V2Arm | undefined, id: string, need: number): Outcome {
  const r = arm?.items[id];
  if (!r) return 'missed';
  if (id.startsWith('N')) return r.exact >= need ? 'abstained' : 'false-alarm';
  if (r.exact >= need) return 'exact';
  if (r.judged >= need) return 'alt';
  return r.yes >= need ? 'detected' : 'missed';
}

function runsText(arm: V2Arm | undefined, id: string, runs: number): string {
  const r = arm?.items[id];
  if (!r) return '';
  if (id.startsWith('N')) return `said no in ${r.exact} of ${runs} runs`;
  return `exact in ${r.exact} of ${runs} runs`;
}

const fmtP = (p: number | undefined) => (p == null ? '—' : p >= 0.9995 ? '1.0' : p < 0.001 ? p.toFixed(4) : p.toFixed(3));

/* A right answer stands up, a half-right one is hollow, a miss lies flat on the baseline. */
const Glyph: React.FC<{ o: Outcome }> = ({ o }) => (
  <svg className={`g g-${o}`} width="12" height="20" viewBox="0 0 12 20" aria-hidden="true">
    {o === 'exact' && <rect x="4" y="1" width="4" height="18" />}
    {o === 'alt' && (
      <>
        <rect x="4.5" y="1.5" width="3" height="17" />
        <rect className="g-alt-fill" x="4.5" y="10" width="3" height="8.5" />
      </>
    )}
    {o === 'detected' && <rect x="4.5" y="1.5" width="3" height="17" />}
    {o === 'missed' && <rect x="4" y="15" width="4" height="4" />}
    {o === 'abstained' && <circle cx="6" cy="16" r="2.5" />}
    {o === 'false-alarm' && <path d="M2 11 L10 19 M10 11 L2 19" />}
  </svg>
);

export const Benchmark: React.FC<{
  benchmark: BenchmarkReport;
  v2: BenchmarkV2;
  goldItems: GoldItem[];
  wall: Wall;
  pick: string;
  onPick: (id: string) => void;
}> = ({ benchmark, v2, goldItems, wall, pick, onPick }) => {
  const arms = ARMS.map((a) => ({ ...a, m: v2.arms.find((x) => x.arm_id === a.id) }));
  const byId = Object.fromEntries(arms.map((a) => [a.id, a.m])) as Record<string, V2Arm | undefined>;
  const full = byId.arm_a;
  const r180 = byId.arm_r180;
  const chunks = byId.arm_b;
  const rolling = byId.arm_c;
  const runs = v2.replicates;
  const need = Math.floor(runs / 2) + 1;

  const groups = (() => {
    const byDist = (a: GoldItem, b: GoldItem) => a.token_distance - b.token_distance;
    const inWin = goldItems.filter((g) => g.span_bucket === 'in_window_lt_180k').sort(byDist);
    const cross = goldItems.filter((g) => g.span_bucket === 'cross_window_gt_180k').sort(byDist);
    const neg = Object.keys(full?.items ?? {})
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

  const best = (pick: (m: V2Arm) => number) => Math.max(...arms.map((a) => (a.m ? pick(a.m) : 0)));
  const inWinBest = best((m) => m.in_window.majority_correct);
  const crossBest = best((m) => m.cross_window.majority_correct);
  const allBest = best((m) => m.positives.majority_correct);
  const judgedBest = best((m) => m.judged.majority_correct);

  const primary = v2.tests.arm_a_vs_arm_b_all_positives;
  const vsRolling = v2.tests.arm_a_vs_arm_c_all_positives;
  const cal = v2.calibration;
  const tokenRatio = full && r180 ? full.total_prompt_tokens / r180.total_prompt_tokens : 0;

  return (
    <Section
      id="benchmark"
      num="02"
      kicker="Benchmark"
      wall={wall}
      title={pageTitle('benchmark')}
      stat={
        <>
          {rolling?.positives.majority_correct}
          <span>/24</span>
        </>
      }
      statCap={`pinned down by rolling compaction, in every run. Full context and 180K retrieval got ${full?.positives.majority_correct}/24 each, chunk + merge ${chunks?.positives.majority_correct}/24.`}
      spec={[
        ['Frozen', 'commit 4b8c1f1, before any run'],
        ['Judge', 'none · record-ID match ±25'],
        ['Queries', '24 real failures + 8 controls'],
        ['Model', `Savant 1.4 · ${v2.reasoning_effort} effort · ${runs} runs`],
      ]}
    >
      <p className="prose">
        Each question asks whether a specific failure happened and, if so, which records hold the cause and the
        failure. Every method answers one question per call, at the same effort setting, {runs} times over. A question
        counts for a method when at least {need} of its {runs} runs cite records within 25 of the hand-verified ones.
        The protocol was committed before the first call, and the questions and scoring code are the ones frozen for
        the first run.
      </p>

      <Fig
        num="05"
        caption="Every answer from every method"
        aside={`one column per question, sorted by distance between cause and failure; each mark is the majority of ${runs} runs`}
        wide
        note={
          <span className="legend">
            <span>
              <Glyph o="exact" /> exact records
            </span>
            <span>
              <Glyph o="alt" /> different pair, judged real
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
              Outcome of each of the 32 questions for each of the five methods. The number row picks a question.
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
                      const o = outcome(a.m, id, need);
                      return (
                        <td
                          key={id}
                          className={`${i === 0 && gi > 0 ? 'mx-gap' : ''} ${id === cur ? 'is-cur' : ''}`}
                          onMouseEnter={() => setHover(id)}
                          onClick={() => setPick(id)}
                          title={`${id} · ${a.name}: ${OUTCOME_TEXT[o]} (${runsText(a.m, id, runs)})`}
                        >
                          <Glyph o={o} />
                          <span className="sr">
                            {id}: {OUTCOME_TEXT[o]}
                          </span>
                        </td>
                      );
                    })
                  )}
                  <td className={`mx-total ${a.m?.positives.majority_correct === allBest ? 'is-best' : ''}`}>
                    {a.m?.positives.majority_correct}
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
              const o = outcome(a.m, cur, need);
              return (
                <li key={a.id}>
                  <Glyph o={o} />
                  <span>
                    <b>{a.name}</b> {OUTCOME_TEXT[o]} <span className="mx-runs">· {runsText(a.m, cur, runs)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </Fig>

      <p className="prose">
        Rolling compaction is how an agent actually carries memory: read a window, write notes, move on. Given the
        question only at the end, it pinned down nothing in any of {runs} runs. The four methods that see the question
        first all said “yes” to the 24 real failures and “no” to the 8 controls. They differ in how often they point
        at the right records, and there full context and plain keyword retrieval finished level, with chunking three
        behind.
      </p>

      <Fig
        num="06"
        caption="Scores"
        aside="95% Wilson intervals in brackets; the judged column is a separate, reader-scored measure"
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
            <caption className="sr">Scores, cost and time for each of the five methods</caption>
            <thead>
              <tr className="tbl-groups">
                <td />
                <th scope="colgroup" colSpan={4}>
                  <span>Pinned to the exact records, majority of {runs} runs</span>
                </th>
                <th scope="colgroup">
                  <span>Said “no”</span>
                </th>
                <th scope="colgroup">
                  <span>Judged</span>
                </th>
                <th scope="colgroup" colSpan={3}>
                  <span>Cost of all {runs} runs</span>
                </th>
              </tr>
              <tr>
                <th scope="col">Method</th>
                <th scope="col" className="r">One window</th>
                <th scope="col" className="r">Across windows</th>
                <th scope="col" className="r">All 24</th>
                <th scope="col" className="r">Each run</th>
                <th scope="col" className="r">8 controls</th>
                <th scope="col" className="r">All 24</th>
                <th scope="col" className="r">Calls</th>
                <th scope="col" className="r">Prompt tokens</th>
                <th scope="col" className="r">Time, summed</th>
              </tr>
            </thead>
            <tbody>
              {arms.map((a) => {
                const m = a.m;
                if (!m) return null;
                const empty = m.positives.majority_correct === 0;
                return (
                  <tr key={a.id}>
                    <th scope="row">{a.name}</th>
                    <td className={`r ${m.in_window.majority_correct === inWinBest ? 'is-best' : ''}`}>
                      {m.in_window.majority_correct}/{m.in_window.total}
                      <i>{fmtCi(m.in_window.ci95 ?? undefined)}</i>
                    </td>
                    <td className={`r ${m.cross_window.majority_correct === crossBest ? 'is-best' : ''}`}>
                      {m.cross_window.majority_correct}/{m.cross_window.total}
                      <i>{fmtCi(m.cross_window.ci95 ?? undefined)}</i>
                    </td>
                    <td className={`r ${m.positives.majority_correct === allBest ? 'is-best' : ''}`}>
                      {m.positives.majority_correct}/{m.positives.total}
                      <i>{fmtCi(m.positives.ci95 ?? undefined)}</i>
                    </td>
                    <td className="r">{m.positives.per_replicate.join(' · ')}</td>
                    <td className="r">
                      {m.negatives.majority_correct}/{m.negatives.total}
                      <i>{empty ? 'empty: nearly all “no”' : fmtCi(m.negatives.ci95 ?? undefined)}</i>
                    </td>
                    <td className={`r ${m.judged.majority_correct === judgedBest ? 'is-best' : ''}`}>
                      {m.judged.majority_correct}/{m.positives.total}
                      <i>{fmtCi(m.judged.ci95)}</i>
                    </td>
                    <td className="r">{m.num_api_calls}</td>
                    <td className="r">{fmtTok(m.total_prompt_tokens)}</td>
                    <td className="r">{(m.total_latency_s / 3600).toFixed(1)} h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollX>

        <div className="split">
          <div>
            <div className="label">Full context against each method, exact McNemar</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Exact two-sided McNemar tests, full context against each other method</caption>
              <thead>
                <tr>
                  <th scope="col">Against</th>
                  <th scope="col" className="r">Full only · other only</th>
                  <th scope="col" className="r">All 24</th>
                  <th scope="col" className="r">Across windows</th>
                </tr>
              </thead>
              <tbody>
                {arms.slice(1).map((a) => {
                  const all = v2.tests[`arm_a_vs_${a.id}_all_positives`];
                  const cross = v2.tests[`arm_a_vs_${a.id}_cross_window`];
                  return (
                    <tr key={a.id}>
                      <th scope="row">
                        {a.name}
                        {a.id === 'arm_b' ? ' (primary)' : ''}
                      </th>
                      <td className="r">
                        {all?.a_only} · {all?.other_only}
                      </td>
                      <td className={`r ${all && all.p < 0.05 ? 'is-best' : ''}`}>p = {fmtP(all?.p)}</td>
                      <td className={`r ${cross && cross.p < 0.05 ? 'is-best' : ''}`}>p = {fmtP(cross?.p)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div>
            <div className="label">How the judged column was checked</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Calibration of the reader behind the judged column</caption>
              <tbody>
                <tr>
                  <th scope="row">Missed pairs a reader judged to be a real occurrence</th>
                  <td className="r">
                    {v2.cited_pairs.accepted}/{v2.cited_pairs.total}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Random pairs the reader rejected</th>
                  <td className="r">
                    {cal.random_pairs_rejected}/{cal.random_pairs_total}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Gold pairs the reader accepted</th>
                  <td className="r">
                    {cal.gold_pairs_accepted}/{cal.gold_pairs_total}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="split">
          <div>
            <div className="label">The first run, kept as it was</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Scores from the first run of the benchmark</caption>
              <thead>
                <tr>
                  <th scope="col">Method</th>
                  <th scope="col" className="r">One window</th>
                  <th scope="col" className="r">Across windows</th>
                  <th scope="col" className="r">All 24</th>
                </tr>
              </thead>
              <tbody>
                {V1_ARMS.map(([id, name]) => {
                  const m = benchmark.arms.find((x) => x.arm_id === id);
                  return (
                    <tr key={id}>
                      <th scope="row">{name}</th>
                      <td className="r">
                        {m?.gold_in_window_matched}/{m?.gold_in_window_total}
                      </td>
                      <td className="r">
                        {m?.gold_cross_window_matched}/{m?.gold_cross_window_total}
                      </td>
                      <td className="r">
                        {m?.gold_matched_total}/{m?.gold_total}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div>
            <div className="label">What changed between the two</div>
            <p className="split-note">
              The first run was frozen at commit 23800d1 and ran once, at low effort. Full context answered 16 questions
              per call; the chunk method got seven calls for the same set. The second run gives every method one
              question per call, the highest effort setting and {runs} runs, and adds retrieval. It was designed after
              the first scores were known, so its protocol was written down and committed before any of its calls.
            </p>
          </div>
        </div>
      </Fig>

      <Caveat>
        <p>
          Full context does not beat short context here. Keyword retrieval into a 180K prompt matched it at{' '}
          {r180?.positives.majority_correct}/24, led across windows ({r180?.cross_window.majority_correct}/12 against{' '}
          {full?.cross_window.majority_correct}/12), and used about {Math.round(tokenRatio)} times fewer prompt tokens.
          The primary test, full context against chunk + merge, was {full?.positives.majority_correct} against{' '}
          {chunks?.positives.majority_correct}, p = {fmtP(primary?.p)}: not significant. The one significant result is
          against rolling compaction, p = {fmtP(vsRolling?.p)}.
        </p>
        <p>
          Retrieval had an easy job. The questions use the log’s own words, and the search pulled both hand-verified
          records into its 180K for 21 of the 24. Questions that cannot name their evidence were not tested.
        </p>
        <p>
          The judged column is weaker evidence than the exact one. Its reader accepted only {cal.gold_pairs_accepted}{' '}
          of the {cal.gold_pairs_total} gold pairs, because it wants the cited record itself to show the event and the
          frozen scorer allows 25 records either side. By it the four question-first methods sit between 20 and 23 of
          24, and no order among them is supported. The cross-window questions are the same 12 facts drawn as arcs on{' '}
          <a href={figHref('overview', 1)}>the tape</a>.
        </p>
      </Caveat>
    </Section>
  );
};

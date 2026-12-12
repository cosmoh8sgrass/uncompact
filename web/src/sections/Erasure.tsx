import React from 'react';
import type { AuditReport, BenchmarkReport, UnpromptedRecoverReport } from '../types';
import { cleanTitle, fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { Meter } from '../components/Marks';
import { ScrollX } from '../components/Bits';
import { withCode } from '../lib/ui';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { figHref, pageTitle } from '../lib/route';

export const Erasure: React.FC<{
  audit: AuditReport;
  benchmark: BenchmarkReport;
  unprompted: UnpromptedRecoverReport;
  wall: Wall;
}> = ({ audit, benchmark, unprompted, wall }) => {
  const comps = audit.compactions;
  const maxPre = Math.max(...comps.map((c) => c.pre_tokens ?? 0));
  const facts = audit.compaction_loss_matrix;
  const bounds = comps.map((c) => c.boundary_id).filter((b) => facts.some((f) => b in f.survival_by_boundary));
  const base = benchmark.natural_compaction_baseline;
  const details = [...(base.details ?? [])].sort((a, b) => b.preserved_prob - a.preserved_prob);
  const checked = base.cross_compaction_gold_checked ?? details.length;
  const kept = base.preserved_in_native_summaries ?? 0;
  const auto = comps.find((c) => c.trigger === 'auto');
  const keptRows = details.filter((d) => d.preserved_prob >= 0.5);
  const lostRows = details.filter((d) => d.preserved_prob < 0.5);

  return (
    <Section
      id="erasure"
      num="01"
      kicker="Erasure"
      wall={wall}
      title={pageTitle('erasure')}
      stat={
        <>
          {checked - kept}
          <span>/{checked}</span>
        </>
      }
      statCap="facts that caused a failure later are not in Claude Code’s own compaction summaries."
      spec={[
        ['Judge', 'Snap 1.3 · noul ≥ 0.50'],
        ['Facts', `${checked} hand-picked + ${facts.length} tracked`],
        ['Summaries', `${comps.length} real isCompactSummary blocks`],
        ['Data', 'wisp sessions (MIT)'],
      ]}
    >
      <p className="prose">
        A long agent session hits its context ceiling and compacts: hundreds of thousands of tokens become a summary of
        about four thousand. This archive did that five times. Each row below is drawn to scale: the hatching is the
        context that went in, and the solid sliver at its left is everything that came out the other side.
      </p>

      <Fig
        num="02"
        caption="Five compactions, to scale"
        aside="context in → summary out"
        wide
        note={
          <>
            <span className="legend">
              <span>
                <i className="sw sw-hatch" /> context that went in
              </span>
              <span>
                <i className="sw sw-solid" /> summary that came out
              </span>
              <span>
                <i className="sw sw-auto" /> triggered by the harness, not the user
              </span>
            </span>
            <p>
              Context sizes are Claude Code’s own pre-compaction counts; summary sizes are estimated from the summary
              text.
            </p>
          </>
        }
      >
        <div className="squeeze" role="table" aria-label="Five compactions, context in and summary out">
          <div className="squeeze-row squeeze-head" role="row">
            <span role="columnheader">Compaction</span>
            <span role="columnheader">Context in, to scale</span>
            <span role="columnheader" className="squeeze-num">
              Tokens in → out
            </span>
            <span role="columnheader" className="squeeze-pct">
              Change
            </span>
          </div>
          {comps.map((c) => {
            const pre = c.pre_tokens ?? 0;
            return (
              <div className={`squeeze-row ${c.trigger === 'auto' ? 'is-auto' : ''}`} key={c.boundary_id} role="row">
                <span className="squeeze-id" role="rowheader">
                  {c.boundary_id} <i>{c.trigger}</i>
                </span>
                <span className="squeeze-track" role="cell" aria-hidden="true">
                  <span className="squeeze-pre" style={{ width: `${(pre / maxPre) * 100}%` }}>
                    <span className="squeeze-sum" style={{ width: `${(c.summary_est_tokens / pre) * 100}%` }} />
                  </span>
                </span>
                <span className="squeeze-num" role="cell">
                  {fmtInt(pre)} → {fmtInt(c.summary_est_tokens)}
                </span>
                <span className="squeeze-pct" role="cell">−{((1 - c.summary_est_tokens / pre) * 100).toFixed(1)}%</span>
              </div>
            );
          })}
        </div>
      </Fig>

      <p className="prose">
        To see what that costs, {facts.length} rules and lessons were taken verbatim from the transcript and Snap was
        asked, for every later summary, how likely it is that the summary still carries the fact. Ten standing ticks
        mean it does. Ten dots mean it almost certainly does not.
      </p>

      <Fig
        num="03"
        caption="Does each fact survive each summary?"
        aside={`${facts.length} facts × ${bounds.length} later summaries`}
        note={
          <>
            Each tick is ten points of Snap 1.3’s probability that the summary preserves the fact. A dash means the
            fact had not been stated yet. No tracked fact predates C1.
          </>
        }
      >
        <ScrollX label="Fact survival table">
          <table className="hm">
            <caption className="sr">
              Probability that each tracked fact is still in each later compaction summary, and whether the fact was
              broken afterwards
            </caption>
            <thead>
              <tr>
                <th scope="col">Fact, as first stated</th>
                {bounds.map((b) => (
                  <th scope="col" key={b} className={b === auto?.boundary_id ? 'is-auto' : ''}>
                    {b}
                    {b === auto?.boundary_id ? <i> auto</i> : null}
                  </th>
                ))}
                <th scope="col" className="hm-later">
                  Afterwards
                </th>
              </tr>
            </thead>
            <tbody>
              {facts.map((f) => (
                <tr key={f.id}>
                  <th scope="row">
                    <span className="hm-fact">{withCode(f.fact)}</span>
                    <span className="hm-meta">
                      {f.id} · {f.fact_type.replace('_', ' ')} · {f.origin_record_id} at {fmtTok(f.origin_tokens)}
                    </span>
                  </th>
                  {bounds.map((b) => {
                    const p = f.survival_by_boundary[b];
                    if (p == null) {
                      return (
                        <td key={b} className={`hm-na ${b === auto?.boundary_id ? 'is-auto' : ''}`}>
                          <span aria-hidden="true">—</span>
                          <span className="sr">not stated yet</span>
                        </td>
                      );
                    }
                    const gone = p < 0.5;
                    return (
                      <td key={b} className={`${gone ? 'is-gone' : ''} ${b === auto?.boundary_id ? 'is-auto' : ''}`}>
                        <Meter p={p} h={18} />
                        <span className="hm-p">{fmtPct(p, 1)}</span>
                      </td>
                    );
                  })}
                  <td className="hm-later">
                    {f.violated_later ? (
                      <span className="tag tag-crit">
                        broken{' '}
                        {f.token_distance_to_violation != null ? `+${fmtTok(f.token_distance_to_violation)} tok` : 'later'}
                      </span>
                    ) : (
                      <span className="tag">held</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollX>
      </Fig>

      <p className="prose">
        The one compaction the harness triggered by itself, {auto?.boundary_id}, is the column that empties: three
        rules sitting at 85–94% in the summary before it fall under 2%. One of those is the agent’s own rule to
        separate “commanded” from “confirmed”, which it had already broken once, 51K tokens after writing it. A fourth
        rule holds through {auto?.boundary_id} and is dropped by C5.
      </p>

      <Fig
        num="04"
        caption={`${checked} facts that mattered again, checked against the native summaries`}
        aside={`${kept} kept · ${checked - kept} lost`}
        note={
          <>
            These are the same 12 cross-compaction items as the arcs on <a href={figHref('overview', 1)}>the tape</a>,
            scored against all five summaries.
          </>
        }
      >
        <div className="kept">
          {(
            [
              ['Still in the summaries', keptRows, true],
              ['Gone from the summaries', lostRows, false],
            ] as const
          ).map(([label, rows, isKept]) => (
            <section key={label} className={isKept ? 'is-kept' : ''}>
              <h3>
                {label} <span>{rows.length}</span>
              </h3>
              <ol className="kept-list">
                {rows.map((d) => (
                  <li key={d.gold_id}>
                    <Meter p={d.preserved_prob} h={14} />
                    <span className="kept-p">{fmtPct(d.preserved_prob, 1)}</span>
                    <span className="kept-id">{d.gold_id}</span>
                    <span className="kept-title">{withCode(cleanTitle(d.title))}</span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </Fig>

      <div className="rerun">
        <h2 className="rerun-h">Live unprompted recovery — no hand-picked rules</h2>
        <p className="prose">
          The 9-row matrix and 12-fact check above were hand-selected. To test whether full context can recover erased
          rules with <b>no query and no hand-picked list</b>, we ran a pre-registered 3-arm benchmark (3 runs each,{' '}
          <code>{unprompted.reasoning_effort}</code> effort), grounded every citation deterministically, pooled all
          arms blind to arm identity ({unprompted.pool_summary.total_unique_grounded} unique grounded rules →{' '}
          {unprompted.pool_summary.verified_durable_rules} Snap-verified durable rules), and scored each against all
          five real compaction summaries.
        </p>

        <div className="split" style={{ marginTop: 22 }}>
          <div>
            <div className="label">Unprompted compaction recovery (majority of 3 runs, blind pooled key)</div>
            <ScrollX label="Unprompted compaction recovery benchmark">
              <table className="tbl tbl-tight">
                <caption className="sr">Comparison of Full 1.31M, 180K Chunks+Merge, and Rolling Compaction on unprompted rule recovery</caption>
                <thead>
                  <tr>
                    <th scope="col">Method</th>
                    <th scope="col" className="r">Calls</th>
                    <th scope="col" className="r">Grounded</th>
                    <th scope="col" className="r">&gt;180K (primary)</th>
                    <th scope="col" className="r">Dropped / viol.</th>
                    <th scope="col" className="r">All rules</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['arm_a', 'Full 1.31M context'],
                      ['arm_b', '180K Chunks + merge'],
                      ['arm_c', 'Rolling compaction'],
                    ] as const
                  ).map(([id, name]) => {
                    const t = unprompted.arm_telemetry[id];
                    const pr = unprompted.primary_cross_window_gt180k.arms[id];
                    const dv = unprompted.secondary_dropped_or_violated.arms[id];
                    const av = unprompted.secondary_all_verified_rules.arms[id];
                    return (
                      <tr key={id}>
                        <th scope="row">{name}</th>
                        <td className="r">{t.calls}</td>
                        <td className="r">
                          {t.grounded_total}/{t.proposed_total}
                        </td>
                        <td className="r">
                          {pr.majority_hits}/{pr.total}
                        </td>
                        <td className={`r ${id === 'arm_a' ? 'is-best' : ''}`}>
                          {dv.majority_hits}/{dv.total}
                        </td>
                        <td className={`r ${id === 'arm_a' ? 'is-best' : ''}`}>
                          {av.majority_hits}/{av.total}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollX>
            <p className="split-note" style={{ marginTop: 10 }}>
              Full 1.31M crushes rolling compaction across dropped/violated rules ({unprompted.secondary_dropped_or_violated.arms.arm_a.majority_hits}/{unprompted.secondary_dropped_or_violated.n} vs 0/{unprompted.secondary_dropped_or_violated.n},{' '}
              <b>p = {unprompted.secondary_dropped_or_violated.arm_a_vs_arm_c.mcnemar_p}</b>; grounding 81.1% vs 14.3%).
              Against the fair short-context rival (180K Chunks + merge, 21 calls), the primary &gt;180K test tied (4/14
              vs 5/14, p = 1.0) while Full edged overall dropped/violated recall (15/47 vs 12/47, p = 0.607) in 7× fewer
              calls and uniquely linked a 731K-token auth-token rule violation (<code>R01544 → R04849</code>).
            </p>
          </div>
          <div>
            <div className="label">Live un-handpicked recovery patches emitted (Arm A consensus)</div>
            <table className="tbl tbl-tight">
              <caption className="sr">Number of live Arm A consensus rules dropped at each Wisp compaction wall</caption>
              <thead>
                <tr>
                  <th scope="col">Wall</th>
                  <th scope="col">Trigger</th>
                  <th scope="col" className="r">Checked</th>
                  <th scope="col" className="r">Restored</th>
                </tr>
              </thead>
              <tbody>
                {unprompted.live_recovery_patches.map((p) => (
                  <tr key={p.boundary_id}>
                    <th scope="row">{p.boundary_id}</th>
                    <td>{p.trigger}</td>
                    <td className="r">{p.checked_arm_a_consensus_rules}</td>
                    <td className={`r ${p.trigger === 'auto' ? 'is-best' : ''}`}>
                      {p.dropped_rules}/{p.checked_arm_a_consensus_rules}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="split-note" style={{ marginTop: 10 }}>
              Without any hand-picked rule list, live <code>uncompact recover</code> confirms the same pattern: the sole
              auto-compaction <b>C4</b> silently wiped <b>12 of 18 (66.7%)</b> consensus pre-compaction rules, versus
              7/18 at manual C3 and 7/19 at manual C5.
            </p>
          </div>
        </div>
      </div>

      <Caveat>
        <p>
          The three hand-picked rules that vanished at {auto?.boundary_id} returned at 98.7–99.6% in C5, a manual
          compaction, so that episode was a window of amnesia rather than permanent loss. In the live unprompted
          benchmark above, full 1.31M context beats rolling compaction decisively (15/47 vs 0/47, p = 0.00006) but
          statistically ties 180K chunks + merge (4/14 vs 5/14 on &gt;180K, p = 1.0; 15/47 vs 12/47 overall, p = 0.607).
        </p>
      </Caveat>
    </Section>
  );
};

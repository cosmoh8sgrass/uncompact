import React from 'react';
import type { AuditReport, BenchmarkReport } from '../types';
import { cleanTitle, fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { Meter } from '../components/Marks';
import { ScrollX } from '../components/Bits';
import { withCode } from '../lib/ui';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { figHref, pageTitle } from '../lib/route';

export const Erasure: React.FC<{ audit: AuditReport; benchmark: BenchmarkReport; wall: Wall }> = ({
  audit,
  benchmark,
  wall,
}) => {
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

      <Caveat>
        <p>
          The three rules that vanished at {auto?.boundary_id} are back at 98.7–99.6% in C5, a manual compaction, so
          this is a window of amnesia and not a permanent loss. The 12 facts were picked by hand because they crossed
          a compaction; this measures those facts, not a rate for all facts. Snap is the scorer here, unlike the
          benchmark, which uses no model as judge.
        </p>
      </Caveat>
    </Section>
  );
};

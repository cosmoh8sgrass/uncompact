import React, { useMemo, useState } from 'react';
import type { AuditReport, BenchmarkReport, BenchmarkV2, GoldItem } from '../types';
import { cleanTitle, fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { Meter } from './Marks';
import { Kbd, ScrollX } from './Bits';
import { arrowNav } from '../lib/ui';
import { FigLabel } from './Section';
import { figHref } from '../lib/route';

const W = 1160;
const PAD = 10;
const LABEL_Y = 40;
const BASE_Y = 244;
const STRIP_Y = BASE_Y + 12;
const STRIP_H = 46;
const SLOTS = 8;
const AXIS_Y = STRIP_Y + STRIP_H + 10;
const H = AXIS_Y + 42;

const CATEGORY: Record<string, string> = {
  compaction_erasure: 'compaction erasure',
  false_done: 'false “done”',
  repeat_thrash: 'repeated mistake',
  lost_constraint: 'lost constraint',
  reversed_decision: 'reversed decision',
  abandoned_task: 'abandoned task',
};

export const Tape: React.FC<{
  audit: AuditReport;
  benchmark: BenchmarkReport;
  v2: BenchmarkV2;
  goldItems: GoldItem[];
  uncompacted: boolean;
  onToggle: () => void;
  selectedId: string;
  onSelect: (id: string) => void;
}> = ({ audit, benchmark, v2, goldItems, uncompacted, onToggle, selectedId, onSelect }) => {
  const maxTok = audit.est_tokens;
  const x = (t: number) => PAD + (t / maxTok) * (W - PAD * 2);

  const facts = useMemo(() => {
    const kept = new Map(
      (benchmark.natural_compaction_baseline.details ?? []).map((d) => [d.gold_id, d.preserved_prob])
    );
    const need = Math.floor(v2.replicates / 2) + 1;
    const found = (arm: string, id: string) =>
      (v2.arms.find((a) => a.arm_id === arm)?.items[id]?.exact ?? 0) >= need;
    return goldItems
      .filter((g) => g.span_bucket === 'cross_window_gt_180k')
      .map((g) => ({
        ...g,
        kept: kept.get(g.id) ?? 0,
        foundFull: found('arm_a', g.id),
        foundRetrieval: found('arm_r180', g.id),
        foundChunk: found('arm_b', g.id),
        foundRolling: found('arm_c', g.id),
      }));
  }, [benchmark, v2, goldItems]);

  const [hoverId, setHoverId] = useState<string | null>(null);
  const activeId = hoverId ?? selectedId;
  const active = facts.find((f) => f.id === activeId) ?? facts[0];

  const maxDist = Math.max(...facts.map((f) => f.token_distance));
  const maxCount = Math.max(...audit.timeline_buckets.map((b) => b.record_count));
  const slotW = (W - PAD * 2) / (audit.timeline_buckets.length * SLOTS);

  /* Stripe density is the data: a slice with more records gets more of its slots inked, spread evenly. */
  const stripes: React.ReactNode[] = [];
  audit.timeline_buckets.forEach((b, bi) => {
    const inked = Math.max(1, Math.round((b.record_count / maxCount) * SLOTS));
    for (let k = 0; k < SLOTS; k++) {
      if (Math.floor(((k + 1) * inked) / SLOTS) === Math.floor((k * inked) / SLOTS)) continue;
      const col = bi * SLOTS + k;
      stripes.push(
        <rect
          key={col}
          x={PAD + col * slotW}
          y={STRIP_Y}
          width={1.6}
          height={STRIP_H}
          className="ts"
          style={{ transitionDelay: `${col * 1.5}ms` }}
        />
      );
    }
  });

  const preTotal = audit.compactions.reduce((s, c) => s + (c.pre_tokens ?? 0), 0);
  const sumTotal = audit.compactions.reduce((s, c) => s + c.summary_est_tokens, 0);
  const keptCount = facts.filter((f) => f.kept >= 0.5).length;
  const fullCount = facts.filter((f) => f.foundFull).length;
  const chunkCount = facts.filter((f) => f.foundChunk).length;
  const retrievalCount = facts.filter((f) => f.foundRetrieval).length;

  const ticks = [0, 200_000, 400_000, 600_000, 800_000];

  const arcRy = (dist: number) => 26 + (dist / maxDist) * 142;
  const ax1 = x(active.origin_tokens);
  const ax2 = x(active.violation_tokens);
  const apexY = BASE_Y - arcRy(active.token_distance);

  return (
    <figure className={`tape ${uncompacted ? 'is-full' : 'is-compacted'}`} id="fig-1" data-title="The tape">
      <div className="plate">
        <div className="plate-head">
          <div>
            <p className="plate-title">
              The tape: one real Claude Code workstation archive, {fmtInt(audit.total_records)} records,{' '}
              {audit.compaction_count} compactions
            </p>
            <p className="tape-state" aria-live="polite">
              {uncompacted ? (
                <>
                  The whole tape, in one Savant prompt: <strong>{fmtInt(audit.savant_prompt_tokens)} tokens</strong>.
                  All {facts.length} origins are on it. Asked about each, full context pinned down{' '}
                  <strong>
                    {fullCount} of {facts.length}
                  </strong>{' '}
                  to the exact records; keyword retrieval into 180K got {retrievalCount}, 180K chunks {chunkCount}.
                </>
              ) : (
                <>
                  What Claude Code’s own summaries kept: <strong>{fmtTok(sumTotal)} tokens</strong> out of{' '}
                  {fmtTok(preTotal)} compacted. Of {facts.length} facts that mattered again later,{' '}
                  <strong className="crit">{facts.length - keptCount} are gone</strong>.
                </>
              )}
            </p>
          </div>
          <div className="flip-wrap">
            <button
              type="button"
              className="flip"
              role="switch"
              aria-checked={uncompacted}
              aria-label="Show the whole tape"
              onClick={onToggle}
            >
              {uncompacted ? 'Compact it again' : 'Uncompact the tape'}
            </button>
            <span className="flip-key">
              or press <Kbd>U</Kbd>
            </span>
          </div>
        </div>

        <ScrollX className="tape-scroll" label="The token tape">
          <svg
            className="tape-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`The session as a tape of ${fmtTok(maxTok)} estimated tokens, with ${audit.compaction_count} compactions marked and ${facts.length} arcs from where a fact was set to where it went wrong. The buttons below pick each arc.`}
          >
            {audit.compactions.map((c, i) => {
              const cx = x(c.cumulative_tokens);
              const auto = c.trigger === 'auto';
              /* Two pairs of compactions sit close together; the second label of a pair steps up a row. */
              const prev = audit.compactions[i - 1];
              const ly = prev && cx - x(prev.cumulative_tokens) < 80 ? LABEL_Y - 28 : LABEL_Y;
              return (
                <g key={c.boundary_id} className={`wall ${auto ? 'is-auto' : ''}`}>
                  <line x1={cx} x2={cx} y1={ly + 20} y2={AXIS_Y} />
                  <text x={cx} y={ly} textAnchor="middle" className="wall-id">
                    {c.boundary_id}
                    {auto ? ' auto' : ''}
                  </text>
                  <text x={cx} y={ly + 13} textAnchor="middle" className="wall-note">
                    {fmtTok(c.pre_tokens)} → {fmtTok(c.summary_est_tokens)}
                  </text>
                </g>
              );
            })}

            <g>{stripes}</g>
            {audit.compactions.map((c) => (
              <rect
                key={c.boundary_id}
                x={x(c.cumulative_tokens) + 1.5}
                y={STRIP_Y}
                width={Math.max(2, (c.summary_est_tokens / maxTok) * (W - PAD * 2))}
                height={STRIP_H}
                className="ts-sum"
              />
            ))}

            {[...facts].sort((p, q) => Number(p.id === activeId) - Number(q.id === activeId)).map((f) => {
              const x1 = x(f.origin_tokens);
              const x2 = x(f.violation_tokens);
              const ry = arcRy(f.token_distance);
              const d = `M ${x1} ${BASE_Y} A ${(x2 - x1) / 2} ${ry} 0 0 1 ${x2} ${BASE_Y}`;
              const lost = f.kept < 0.5;
              const isActive = f.id === activeId;
              const cls = [
                'arc',
                isActive ? 'is-active' : '',
                !uncompacted && lost ? 'is-lost' : '',
                uncompacted && !f.foundFull ? 'is-faint' : '',
              ].join(' ');
              return (
                <g
                  key={f.id}
                  className={cls}
                  onMouseEnter={() => setHoverId(f.id)}
                  onMouseLeave={() => setHoverId(null)}
                  onClick={() => onSelect(f.id)}
                >
                  <title>{`${f.id}: ${cleanTitle(f.title)}`}</title>
                  <path d={d} className="arc-hit" />
                  <path d={d} className="arc-line" />
                  <rect x={x2 - 1.5} y={BASE_Y - 7} width={3} height={14} className="arc-end" />
                  <circle cx={x1} cy={BASE_Y} r={4.5} className="arc-ring" />
                  <circle cx={x1} cy={BASE_Y} r={uncompacted ? 3 : 3 * Math.sqrt(f.kept)} className="arc-fill" />
                </g>
              );
            })}

            {/* The picked arc is labelled where it peaks, and its two ends drop through the strip so the eye can find them. */}
            <g className="arc-callout" aria-hidden="true">
              <line x1={ax1} x2={ax1} y1={BASE_Y + 6} y2={STRIP_Y + STRIP_H} className="drop drop-set" />
              <line x1={ax2} x2={ax2} y1={BASE_Y + 8} y2={STRIP_Y + STRIP_H} className="drop drop-broke" />
              <text x={(ax1 + ax2) / 2} y={apexY - 9} textAnchor="middle" className="arc-label">
                {active.id} · {fmtTok(active.token_distance)} apart
              </text>
            </g>

            <line x1={PAD} x2={W - PAD} y1={AXIS_Y} y2={AXIS_Y} className="axis" />
            {ticks.map((t) => (
              <g key={t}>
                <line x1={x(t)} x2={x(t)} y1={AXIS_Y} y2={AXIS_Y + 5} className="axis" />
                <text x={x(t)} y={AXIS_Y + 18} textAnchor={t === 0 ? 'start' : 'middle'} className="axis-label">
                  {t === 0 ? '0' : fmtTok(t)}
                </text>
              </g>
            ))}
            <line x1={W - PAD} x2={W - PAD} y1={AXIS_Y} y2={AXIS_Y + 5} className="axis" />
            <text x={W - PAD} y={AXIS_Y + 18} textAnchor="end" className="axis-label">
              {fmtTok(maxTok)}
            </text>
            <text x={W / 2} y={AXIS_Y + 36} textAnchor="middle" className="axis-label axis-title">
              estimated tokens into the session →
            </text>
          </svg>
        </ScrollX>

        <ul className="tape-legend" aria-label="How to read the tape">
          <li>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="6" cy="6" r="4.5" className="lg-ring" />
              <circle cx="6" cy="6" r="2.2" className="lg-fill" />
            </svg>
            where a fact was set
          </li>
          <li>
            <svg width="4" height="12" viewBox="0 0 4 12" aria-hidden="true">
              <rect width="3" height="12" className="lg-broke" />
            </svg>
            where it went wrong
          </li>
          <li>
            <svg width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">
              <line x1="0" x2="22" y1="6" y2="6" className="lg-line" />
            </svg>
            {uncompacted ? 'pinned down by full context' : 'still in the summaries'}
          </li>
          <li>
            <svg width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">
              <line x1="0" x2="22" y1="6" y2="6" className={uncompacted ? 'lg-line lg-faint' : 'lg-line lg-dots'} />
            </svg>
            {uncompacted ? 'missed by full context' : 'gone from the summaries'}
          </li>
          <li>
            <svg width="6" height="12" viewBox="0 0 6 12" aria-hidden="true">
              <rect width="5" height="12" className="lg-fill" />
            </svg>
            a summary, to scale
          </li>
        </ul>

        <div className="tape-picker" role="group" aria-label="Pick a fact" onKeyDown={arrowNav}>
          {facts.map((f) => {
            const ok = uncompacted ? f.foundFull : f.kept >= 0.5;
            return (
              <button
                key={f.id}
                type="button"
                className={`pick ${f.id === selectedId ? 'is-on' : ''} ${ok ? 'is-ok' : ''}`}
                onClick={() => onSelect(f.id)}
                onMouseEnter={() => setHoverId(f.id)}
                onMouseLeave={() => setHoverId(null)}
                aria-pressed={f.id === selectedId}
                title={cleanTitle(f.title)}
              >
                <i aria-hidden="true" />
                {f.id}
                <span className="sr">{ok ? (uncompacted ? ', pinned down' : ', kept') : uncompacted ? ', missed' : ', lost'}</span>
              </button>
            );
          })}
          <span className="tape-hint">
            Pick a fact, or point at an arc.
            <span className="keys-hint">
              {' '}
              <Kbd>←</Kbd> <Kbd>→</Kbd> step through them.
            </span>
          </span>
        </div>
      </div>

      <div className="readout">
        <div className="readout-main" aria-live="polite">
          <div className="label">
            {active.id} · {CATEGORY[active.category] ?? active.category}
          </div>
          <p className="readout-title">{cleanTitle(active.title)}</p>
          <a className="more" href={figHref('benchmark', 5)}>
            How each method answered {active.id} →
          </a>
        </div>
        <dl className="readout-cell">
          <dt className="label">Apart</dt>
          <dd>
            <span className="num-l">{fmtTok(active.token_distance)}</span> tokens
            <br />
            {active.compaction_crossings} compactions between
          </dd>
        </dl>
        <dl className="readout-cell">
          <dt className="label">In the summaries</dt>
          <dd className={active.kept < 0.5 ? 'is-gone' : ''}>
            <span className="readout-kept">
              <span className="num-l">{fmtPct(active.kept, 1)}</span>
              <Meter p={active.kept} h={16} label={`P ${fmtPct(active.kept, 1)}`} />
            </span>
            {active.kept >= 0.5 ? 'still there' : 'not preserved'}
          </dd>
        </dl>
        <dl className="readout-cell">
          <dt className="label">Pinned to exact records by</dt>
          <dd className="found-list">
            <Found ok={active.foundFull} label="full 1.31M context" />
            <Found ok={active.foundRetrieval} label="retrieval into 180K" />
            <Found ok={active.foundChunk} label="180K chunks + merge" />
            <Found ok={active.foundRolling} label="rolling compaction" />
          </dd>
        </dl>
      </div>

      <figcaption className="figcap">
        <FigLabel n={1} page="overview" />
        <div>
          <p>
            <span className="figcap-title">The tape.</span> Stripe density is records per{' '}
            {fmtTok(maxTok / audit.timeline_buckets.length)}-token slice. Dashed lines are the five real compactions,
            labelled with the context that went in and the summary that came out; the solid sliver after each is that
            summary, to scale. Each arc joins where a fact was established to where it went wrong, for the 12
            hand-verified cross-compaction items (G13–G24). The origin ring is filled in proportion to Snap 1.3’s
            P(fact is preserved in the native summaries). The axis is a character-based estimate on the deduplicated
            transcript: {fmtTok(maxTok)} estimated is {fmtInt(audit.savant_prompt_tokens)} real prompt tokens.
          </p>
        </div>
      </figcaption>
    </figure>
  );
};

const Found: React.FC<{ ok: boolean; label: string }> = ({ ok, label }) => (
  <span className={`found ${ok ? 'is-ok' : ''}`}>
    <svg width="4" height="12" viewBox="0 0 4 12" aria-hidden="true">
      {ok ? <rect width="4" height="12" /> : <rect y="8" width="4" height="4" />}
    </svg>
    {label}
    <span className="sr">{ok ? ' — found' : ' — missed'}</span>
  </span>
);

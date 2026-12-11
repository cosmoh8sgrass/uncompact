import React, { useMemo, useState } from 'react';
import type { AuditReport, BenchmarkReport, GoldItem } from '../types';
import { cleanTitle, fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { Meter } from './Marks';

const W = 1160;
const PAD = 10;
const LABEL_Y = 40;
const BASE_Y = 244;
const STRIP_Y = BASE_Y + 12;
const STRIP_H = 46;
const SLOTS = 8;
const AXIS_Y = STRIP_Y + STRIP_H + 10;
const H = AXIS_Y + 24;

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
  goldItems: GoldItem[];
  uncompacted: boolean;
  onToggle: () => void;
}> = ({ audit, benchmark, goldItems, uncompacted, onToggle }) => {
  const maxTok = audit.est_tokens;
  const x = (t: number) => PAD + (t / maxTok) * (W - PAD * 2);

  const facts = useMemo(() => {
    const kept = new Map(
      (benchmark.natural_compaction_baseline.details ?? []).map((d) => [d.gold_id, d.preserved_prob])
    );
    const arm = (id: string) => benchmark.arms.find((a) => a.arm_id === id);
    const a = arm('arm_a_full');
    const b = arm('arm_b_chunked');
    const c = arm('arm_c_rolling');
    return goldItems
      .filter((g) => g.span_bucket === 'cross_window_gt_180k')
      .map((g) => ({
        ...g,
        kept: kept.get(g.id) ?? 0,
        foundFull: a?.matched_gold_ids.includes(g.id) ?? false,
        foundChunk: b?.matched_gold_ids.includes(g.id) ?? false,
        foundRolling: c?.matched_gold_ids.includes(g.id) ?? false,
      }));
  }, [benchmark, goldItems]);

  const [selectedId, setSelectedId] = useState<string>('G23');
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

  const ticks = [0, 200_000, 400_000, 600_000, 800_000];


  return (
    <figure className={`tape ${uncompacted ? 'is-full' : 'is-compacted'}`} id="tape">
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
                  to the exact records; 180K chunks got {chunkCount}.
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
            <span className="flip-key">or press U</span>
          </div>
        </div>

        <div className="tape-scroll">
          <svg className="tape-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Token tape with compaction walls and origin-to-failure arcs">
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
                    {fmtTok(c.pre_tokens)}→{fmtTok(c.summary_est_tokens)}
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
              const ry = 26 + (f.token_distance / maxDist) * 142;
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
                  onClick={() => setSelectedId(f.id)}
                >
                  <path d={d} className="arc-hit" />
                  <path d={d} className="arc-line" />
                  <rect x={x2 - 1.5} y={BASE_Y - 7} width={3} height={14} className="arc-end" />
                  <circle cx={x1} cy={BASE_Y} r={4.5} className="arc-ring" />
                  <circle cx={x1} cy={BASE_Y} r={uncompacted ? 3 : 3 * Math.sqrt(f.kept)} className="arc-fill" />
                </g>
              );
            })}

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
          </svg>
        </div>

        <div className="tape-picker" role="group" aria-label="Pick a fact">
          {facts.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`pick ${f.id === selectedId ? 'is-on' : ''}`}
              onClick={() => setSelectedId(f.id)}
              onMouseEnter={() => setHoverId(f.id)}
              onMouseLeave={() => setHoverId(null)}
              aria-pressed={f.id === selectedId}
            >
              {f.id}
            </button>
          ))}
          <span className="tape-hint">hover an arc: where a fact was set, to where it went wrong</span>
        </div>
      </div>

      <div className="readout">
        <div className="readout-main">
          <div className="label">
            {active.id} · {CATEGORY[active.category] ?? active.category}
          </div>
          <p className="readout-title">{cleanTitle(active.title)}</p>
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
            <Found ok={active.foundChunk} label="180K chunks + merge" />
            <Found ok={active.foundRolling} label="rolling compaction" />
          </dd>
        </dl>
      </div>

      <figcaption className="figcap">
        <b>Fig. 1</b>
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

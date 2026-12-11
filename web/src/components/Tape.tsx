import React, { useMemo, useState } from 'react';
import type { AuditReport, BenchmarkReport, GoldItem } from '../types';
import { cleanTitle, fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { lit } from '../lib/dither';
import { Dither } from './Pixel';

const W = 1160;
const PAD = 10;
const CHIP_Y = 2;
const BASE_Y = 214;
const CELL_Y = BASE_Y + 12;
const ROWS = 7;
const SUB = 4;
const PITCH_Y = 7;
const AXIS_Y = CELL_Y + ROWS * PITCH_Y + 6;
const H = AXIS_Y + 26;

const CATEGORY: Record<string, string> = {
  compaction_erasure: 'compaction erasure',
  false_done: 'false "done"',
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
  const colW = (W - PAD * 2) / (audit.timeline_buckets.length * SUB);
  const cell = Math.min(5, colW - 2);

  const summaryCols = new Set(
    audit.compactions.map((c) => Math.min(159, Math.ceil(((c.cumulative_tokens / maxTok) * 160))))
  );

  const cells: React.ReactNode[] = [];
  audit.timeline_buckets.forEach((b, bi) => {
    const litCount = Math.max(1, Math.round((b.record_count / maxCount) * SUB * ROWS));
    for (let k = 0; k < SUB * ROWS; k++) {
      const row = Math.floor(k / SUB);
      const sub = k % SUB;
      const col = bi * SUB + sub;
      const on = k < litCount;
      const isSummary = summaryCols.has(col);
      const ghost = on && lit(0.3, col, row);
      let cls = 'tc tc-off';
      if (on) cls = 'tc tc-on';
      if (!uncompacted) {
        if (isSummary) cls = 'tc tc-on';
        else cls = ghost ? 'tc tc-ghost' : 'tc tc-off';
      }
      cells.push(
        <rect
          key={`${col}-${row}`}
          x={PAD + col * colW + (colW - cell) / 2}
          y={CELL_Y + (ROWS - 1 - row) * PITCH_Y}
          width={cell}
          height={cell}
          className={cls}
          style={{ transitionDelay: `${col * 3}ms` }}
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
    <figure className={`fig tape ${uncompacted ? 'is-full' : 'is-compacted'}`} id="tape">
      <div className="fig-head">
        <figcaption className="cap">
          <b>FIG. 01</b> — The tape · one real Claude Code workstation archive · {fmtInt(audit.total_records)}{' '}
          records · {audit.compaction_count} compactions
        </figcaption>
        <button
          type="button"
          className="flip"
          role="switch"
          aria-checked={uncompacted}
          onClick={onToggle}
          title="Flip between the summaries and the whole tape (press U)"
        >
          <span className={`flip-label ${!uncompacted ? 'is-on' : ''}`}>COMPACTED</span>
          <span className="flip-track" aria-hidden="true">
            <span className="flip-knob" />
          </span>
          <span className={`flip-label ${uncompacted ? 'is-on' : ''}`}>UNCOMPACTED</span>
          <kbd className="kbd">U</kbd>
        </button>
      </div>

      <p className="tape-state" aria-live="polite">
        {uncompacted ? (
          <>
            The whole tape, in one Savant prompt: <strong>{fmtInt(audit.savant_prompt_tokens)} tokens</strong>. All{' '}
            {facts.length} origins are on it. Asked about each, full context pinned down{' '}
            <strong>
              {fullCount} of {facts.length}
            </strong>{' '}
            to the exact records; 180K chunks got {chunkCount}.
          </>
        ) : (
          <>
            What Claude Code's own summaries kept: <strong>{fmtTok(sumTotal)} tokens</strong> out of{' '}
            {fmtTok(preTotal)} compacted. Of {facts.length} facts that mattered again later,{' '}
            <strong className="crit">
              {facts.length - keptCount} are gone
            </strong>
            .
          </>
        )}
      </p>

      <div className="tape-scroll">
        <svg className="tape-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Token tape with compaction walls and origin-to-failure arcs">
          {audit.compactions.map((c) => {
            const cx = x(c.cumulative_tokens);
            const auto = c.trigger === 'auto';
            return (
              <g key={c.boundary_id} className={`wall ${auto ? 'is-auto' : ''}`}>
                <line x1={cx} x2={cx} y1={CHIP_Y + 30} y2={AXIS_Y - 2} />
                <rect x={cx - (auto ? 26 : 15)} y={CHIP_Y} width={auto ? 52 : 30} height={15} />
                <text x={cx} y={CHIP_Y + 11} textAnchor="middle" className="wall-id">
                  {c.boundary_id}
                  {auto ? ' AUTO' : ''}
                </text>
                <text x={cx} y={CHIP_Y + 27} textAnchor="middle" className="wall-note">
                  {fmtTok(c.pre_tokens)}→{fmtTok(c.summary_est_tokens)}
                </text>
              </g>
            );
          })}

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
                <rect x={x2 - 3.5} y={BASE_Y - 3.5} width={7} height={7} className="arc-end" />
                <g transform={`translate(${x1 - 5.5} ${BASE_Y - 5.5})`} className="arc-origin">
                  <rect width={11} height={11} className="arc-origin-box" />
                  {[0, 1, 2].map((gy) =>
                    [0, 1, 2].map((gx) =>
                      uncompacted || lit(f.kept, gx, gy) ? (
                        <rect key={`${gx}-${gy}`} x={1 + gx * 3} y={1 + gy * 3} width={3} height={3} className="arc-origin-px" />
                      ) : null
                    )
                  )}
                </g>
              </g>
            );
          })}

          <g className="tape-cells">{cells}</g>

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
        <span className="tape-hint">hover an arc · origin ▫ to later failure ◾</span>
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
          <dd className="readout-kept">
            <Dither p={active.kept} cols={4} rows={4} cell={6} label={`P ${fmtPct(active.kept, 1)}`} />
            <span>
              <span className={`num-l ${active.kept < 0.5 ? 'crit' : ''}`}>{fmtPct(active.kept, 1)}</span>
              <br />
              {active.kept >= 0.5 ? 'still there' : 'not preserved'}
            </span>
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

      <p className="fig-note">
        Dots are records per {fmtTok(maxTok / audit.timeline_buckets.length)}-token slice. Dashed lines are the five
        real compactions, labelled with the context that went in and the summary that came out. Each arc joins where a
        fact was established to where it went wrong, for the 12 hand-verified cross-compaction items (G13–G24). The
        origin tile is dithered to Snap 1.3's P(fact is preserved in the native summaries). The axis is a
        character-based estimate on the deduplicated transcript: {fmtTok(maxTok)} estimated is{' '}
        {fmtInt(audit.savant_prompt_tokens)} real prompt tokens.
      </p>
    </figure>
  );
};

const Found: React.FC<{ ok: boolean; label: string }> = ({ ok, label }) => (
  <span className={`found ${ok ? 'is-ok' : ''}`}>
    <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true">
      {ok ? <rect width="9" height="9" /> : <rect x="0.5" y="0.5" width="8" height="8" fill="none" />}
    </svg>
    {label}
    <span className="sr">{ok ? ' — found' : ' — missed'}</span>
  </span>
);

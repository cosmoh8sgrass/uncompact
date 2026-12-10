import React, { useMemo } from 'react';
import type { AuditFinding, AuditReport } from '../types';

interface Props {
  report: AuditReport;
  selectedFindingId: string | null;
  onSelectFinding: (id: string) => void;
}

const CATEGORY_COLORS: Record<string, string> = {
  lost_constraint: '#ff5a1f',
  false_done: '#ef4444',
  compaction_erasure: '#f59e0b',
  repeat_thrash: '#a855f7',
  reversed_decision: '#22d3ee',
  abandoned_task: '#94a3b8',
};

export const fmtTok = (n: number | null | undefined): string => {
  if (n == null) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
};

export const FlightTimeline: React.FC<Props> = ({
  report,
  selectedFindingId,
  onSelectFinding,
}) => {
  const width = 1120;
  const height = 270;
  const padL = 44;
  const padR = 28;
  const arcBaseY = 148;
  const barBottomY = 236;
  const barMaxH = 66;
  const plotW = width - padL - padR;

  const maxTok = Math.max(1, report.est_tokens);
  const xForTok = (tok: number) => padL + (Math.min(Math.max(tok, 0), maxTok) / maxTok) * plotW;

  const maxBucketRecords = useMemo(
    () => Math.max(1, ...report.timeline_buckets.map((b) => b.record_count)),
    [report.timeline_buckets]
  );

  const groundedArcFindings = useMemo(
    () =>
      report.findings.filter(
        (f) => f.origin_check?.token_pos != null && f.violation_check?.token_pos != null
      ),
    [report.findings]
  );

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
    tok: Math.round(frac * maxTok),
    x: padL + frac * plotW,
  }));

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-4 shadow-2xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-[#ff5a1f] shadow-[0_0_8px_#ff5a1f]" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-slate-300">
              Flight Data Recorder · Uncompacted Token Stream &amp; Compaction Walls
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Every arc connects a grounded <span className="text-slate-200">Origin</span> record to its downstream{' '}
            <span className="text-slate-200">Violation</span>. Solid = Snap-verified ({report.snap_verified_findings_count});
            dashed = grounded, Snap-flagged ({report.dropped_snap_rejected_count}). Click any arc to inspect receipts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
          {Object.entries(CATEGORY_COLORS).map(([cat, col]) => (
            <span key={cat} className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: col }} />
              {cat.replace('_', ' ')}
            </span>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full min-w-[760px] select-none"
          role="img"
          aria-label="Flight recorder token timeline with compaction boundaries and violation arcs"
        >
          <defs>
            <linearGradient id="wallGlow" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff5a1f" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#ff5a1f" stopOpacity="0.15" />
            </linearGradient>
          </defs>

          {/* Horizontal baseline */}
          <line
            x1={padL}
            y1={arcBaseY}
            x2={width - padR}
            y2={arcBaseY}
            stroke="#243045"
            strokeWidth="1"
          />
          <line
            x1={padL}
            y1={barBottomY}
            x2={width - padR}
            y2={barBottomY}
            stroke="#1e293b"
            strokeWidth="1"
          />

          {/* Activity density bars per bucket */}
          {report.timeline_buckets.map((b) => {
            const x1 = xForTok(b.start_tokens);
            const x2 = xForTok(b.end_tokens);
            const bw = Math.max(4, x2 - x1 - 2);
            const h = Math.max(2, (b.record_count / maxBucketRecords) * barMaxH);
            const hasViolation = b.findings_violation_count > 0;
            return (
              <g key={b.bucket_index}>
                <rect
                  x={x1 + 1}
                  y={barBottomY - h}
                  width={bw}
                  height={h}
                  rx="2"
                  fill={hasViolation ? '#3b1d22' : '#162033'}
                  stroke={hasViolation ? '#ef444466' : '#24324a'}
                  strokeWidth="1"
                />
                {b.user_turns > 0 && (
                  <rect
                    x={x1 + 1}
                    y={barBottomY - Math.min(h, Math.max(3, (b.user_turns / 35) * barMaxH))}
                    width={bw}
                    height={Math.min(h, Math.max(3, (b.user_turns / 35) * barMaxH))}
                    rx="1"
                    fill="#22d3ee44"
                  />
                )}
              </g>
            );
          })}

          {/* Compaction Walls C1..C5 */}
          {report.compactions.map((c) => {
            const cx = xForTok(c.cumulative_tokens);
            const compRatio =
              c.pre_tokens && c.summary_est_tokens
                ? `${(100 * (1 - c.summary_est_tokens / c.pre_tokens)).toFixed(1)}%`
                : '';
            return (
              <g key={c.boundary_id}>
                <line
                  x1={cx}
                  y1={24}
                  x2={cx}
                  y2={barBottomY}
                  stroke="url(#wallGlow)"
                  strokeWidth="2"
                  strokeDasharray="4 3"
                />
                <rect
                  x={cx - 16}
                  y={6}
                  width={32}
                  height={18}
                  rx="4"
                  fill="#ff5a1f"
                />
                <text
                  x={cx}
                  y={18.5}
                  textAnchor="middle"
                  className="font-mono text-[10px] font-bold"
                  fill="#07090d"
                >
                  {c.boundary_id}
                </text>
                {compRatio && (
                  <text
                    x={cx}
                    y={barBottomY + 26}
                    textAnchor="middle"
                    className="font-mono text-[9px]"
                    fill="#ff8a5b"
                  >
                    -{compRatio}
                  </text>
                )}
              </g>
            );
          })}

          {/* Origin -> Violation Arcs */}
          {groundedArcFindings.map((f: AuditFinding) => {
            const x1 = xForTok(f.origin_check!.token_pos!);
            const x2 = xForTok(f.violation_check!.token_pos!);
            const midX = (x1 + x2) / 2;
            const spanRatio = Math.abs(x2 - x1) / plotW;
            const arcH = Math.max(24, Math.min(118, 26 + spanRatio * 145));
            const isSelected = f.id === selectedFindingId;
            const snapPassed = !f.snap || f.snap.verdict_passed;
            const cat = f.snap?.category || f.proposed_category;
            const stroke = snapPassed ? CATEGORY_COLORS[cat] || '#ff5a1f' : '#94a3b8';

            return (
              <g
                key={f.id}
                onClick={() => onSelectFinding(f.id)}
                className="cursor-pointer transition-opacity"
                style={{
                  opacity: selectedFindingId
                    ? isSelected
                      ? 1
                      : snapPassed
                        ? 0.28
                        : 0.16
                    : snapPassed
                      ? 0.92
                      : 0.45,
                }}
              >
                <path
                  d={`M ${x1} ${arcBaseY} Q ${midX} ${arcBaseY - arcH} ${x2} ${arcBaseY}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isSelected ? 3 : snapPassed ? 1.85 : 1.4}
                  strokeDasharray={snapPassed ? undefined : '5 4'}
                />
                <circle
                  cx={x1}
                  cy={arcBaseY}
                  r={isSelected ? 4.5 : 3}
                  fill="#07090d"
                  stroke={stroke}
                  strokeWidth="2"
                />
                <circle
                  cx={x2}
                  cy={arcBaseY}
                  r={isSelected ? 5 : 3.5}
                  fill={stroke}
                />
              </g>
            );
          })}

          {/* Axis ticks */}
          {ticks.map((t) => (
            <g key={t.tok}>
              <line
                x1={t.x}
                y1={barBottomY}
                x2={t.x}
                y2={barBottomY + 5}
                stroke="#475569"
                strokeWidth="1"
              />
              <text
                x={t.x}
                y={barBottomY + 16}
                textAnchor="middle"
                className="font-mono text-[10px]"
                fill="#94a3b8"
              >
                {fmtTok(t.tok)} tok
              </text>
            </g>
          ))}

          <text
            x={padL}
            y={170}
            className="font-mono text-[9px] uppercase tracking-wider"
            fill="#64748b"
          >
            Event density
          </text>
        </svg>
      </div>
    </div>
  );
};

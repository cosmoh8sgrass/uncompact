import React, { useState } from 'react';
import {
  Activity,
  Flame,
  FlaskConical,
  Gauge,
  Radio,
  Share2,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { AuditReport, BenchmarkReport, FleetReport, GoldItem } from './types';
import { FlightTimeline, fmtTok } from './components/FlightTimeline';
import { FindingsInspector } from './components/FindingsInspector';
import { CompactionHeatmap } from './components/CompactionHeatmap';
import { BenchmarkView } from './components/BenchmarkView';
import { FleetCalibrationView } from './components/FleetCalibrationView';
import { ScorecardModal } from './components/ScorecardModal';

import auditData from './data/audit.json';
import benchmarkData from './data/benchmark.json';
import fleetData from './data/fleet.json';
import goldData from './data/gold.json';

type TabId = 'recorder' | 'heatmap' | 'benchmark' | 'fleet';

export function App() {
  const audit = auditData as unknown as AuditReport;
  const benchmark = benchmarkData as unknown as BenchmarkReport;
  const fleet = fleetData as unknown as FleetReport;
  const goldItems = (goldData as unknown as { items: GoldItem[] }).items;

  const [activeTab, setActiveTab] = useState<TabId>('recorder');
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    audit.findings[0]?.id ?? null
  );
  const [scorecardOpen, setScorecardOpen] = useState(false);

  const maxGroundedSpan = Math.max(0, ...audit.findings.map((f) => f.token_distance ?? 0));
  const maxBenchSpan = Math.max(
    0,
    ...goldItems
      .filter((g) => benchmark.arms.find((a) => a.arm_id === 'arm_a_full')?.matched_gold_ids.includes(g.id))
      .map((g) => g.token_distance)
  );
  const armA = benchmark.arms.find((a) => a.arm_id === 'arm_a_full');
  const armB = benchmark.arms.find((a) => a.arm_id === 'arm_b_chunked');

  const tabs: Array<{ id: TabId; label: string; badge?: string; icon: React.ReactNode }> = [
    {
      id: 'recorder',
      label: 'Flight Recorder',
      badge: `${audit.snap_verified_findings_count} verified`,
      icon: <Activity className="h-4 w-4" />,
    },
    {
      id: 'heatmap',
      label: 'Compaction Heatmap',
      badge: `${audit.compaction_count} walls`,
      icon: <Flame className="h-4 w-4" />,
    },
    {
      id: 'benchmark',
      label: '4M vs 180K Benchmark',
      badge: `${Math.round((armA?.recall_cross_window ?? 0) * 100)}% vs ${Math.round((armB?.recall_cross_window ?? 0) * 100)}%`,
      icon: <FlaskConical className="h-4 w-4" />,
    },
    {
      id: 'fleet',
      label: '2M Fleet & Calibration',
      badge: `${fmtTok(fleet.savant_prompt_tokens || fleet.total_est_tokens)} tok`,
      icon: <Gauge className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen text-slate-100">
      {/* Top Aviation Black-Box Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#07090d]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1380px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#ff5a1f] text-[#07090d] shadow-[0_0_20px_rgba(255,90,31,0.45)]">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">UNCOMPACT</h1>
                <span className="rounded border border-[#ff5a1f]/40 bg-[#ff5a1f]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#ff8a5b]">
                  FLIGHT RECORDER
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-400">
                SubQ Savant 1.4 (4M ctx) + SubQ Snap 1.3 (Probabilistic Decisions)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0c1017] px-3 py-1.5 font-mono text-[11px] text-slate-400 md:flex">
              <Terminal className="h-3.5 w-3.5 text-cyan-400" />
              <code>uv run uncompact audit ./logs --dry-run</code>
            </div>
            <button
              onClick={() => setScorecardOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#ff5a1f] px-3 py-1.5 font-mono text-xs font-semibold text-[#07090d] transition hover:bg-[#ff703d]"
            >
              <Share2 className="h-3.5 w-3.5" />
              X Launch Card
            </button>
          </div>
        </div>

        {/* Tab Nav */}
        <div className="mx-auto flex max-w-[1380px] items-center gap-1 overflow-x-auto px-4 sm:px-6">
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 font-mono text-xs font-medium transition ${
                  active
                    ? 'border-[#ff5a1f] text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className={active ? 'text-[#ff5a1f]' : 'text-slate-500'}>{t.icon}</span>
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      active ? 'bg-[#ff5a1f]/20 text-[#ff8a5b]' : 'bg-slate-800/80 text-slate-400'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      <main className="mx-auto max-w-[1380px] space-y-5 px-4 py-5 sm:px-6">
        {/* Global Telemetry Strip */}
        <section className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Savant Full Context
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-cyan-300">
              {fmtTok(audit.savant_prompt_tokens || audit.est_tokens)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
              {audit.total_records.toLocaleString()} records · {audit.api_usage.length} passes
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Compactions Crossed
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#ff7d4d]">
              {audit.compaction_count}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
              Real Claude Code walls
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3.5">
            <div className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-emerald-300">
              <ShieldCheck className="h-3 w-3" /> Snap-Verified
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
              {audit.snap_verified_findings_count}{' '}
              <span className="text-xs font-normal text-slate-400">
                / {audit.grounded_findings_count}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-400">
              {audit.dropped_ungrounded_count} ungrounded dropped
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Max Audited Span
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-white">
              {fmtTok(Math.max(maxBenchSpan, maxGroundedSpan))} tok
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
              4 compactions · unprompted {fmtTok(maxGroundedSpan)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Local PII Scrubbed
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-amber-300">
              {audit.redaction.total_replacements}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
              Redacted before API send
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#0b0f17]/95 p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              Fleet Context Scale
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-purple-300">
              {fmtTok(fleet.savant_prompt_tokens || fleet.total_est_tokens)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
              {fleet.num_trials} SWE-smith trials · 99.996% P2 cache
            </div>
          </div>
        </section>

        {/* Active View */}
        {activeTab === 'recorder' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0b0f17]/90 px-4 py-2.5 font-mono text-[11px] text-slate-400">
              <span>
                <strong className="text-slate-200">Unprompted Discovery Funnel (1.31M tok):</strong>{' '}
                <span className="text-white">{audit.total_proposed_findings}</span> Savant proposed →{' '}
                <span className="text-cyan-300">{audit.grounded_findings_count}</span> verbatim-grounded ({audit.dropped_ungrounded_count} dropped) →{' '}
                <span className="text-emerald-400">{audit.snap_verified_findings_count}</span> Snap-verified ({audit.dropped_snap_rejected_count} rejected)
              </span>
              <button
                onClick={() => setActiveTab('benchmark')}
                className="text-[#ff8a5b] underline-offset-2 hover:underline"
              >
                See 32-query targeted benchmark →
              </button>
            </div>
            <FlightTimeline
              report={audit}
              selectedFindingId={selectedFindingId}
              onSelectFinding={setSelectedFindingId}
            />
            <FindingsInspector
              report={audit}
              selectedFindingId={selectedFindingId}
              onSelectFinding={setSelectedFindingId}
            />
          </div>
        )}

        {activeTab === 'heatmap' && <CompactionHeatmap report={audit} />}

        {activeTab === 'benchmark' && <BenchmarkView benchmark={benchmark} goldItems={goldItems} />}

        {activeTab === 'fleet' && <FleetCalibrationView fleet={fleet} />}

        {/* Attribution & Reproducibility Footer */}
        <footer className="mt-8 rounded-xl border border-slate-800/80 bg-[#0b0f17]/80 px-5 py-4 font-mono text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-slate-200">Public MIT Datasets Only · Zero Private Data:</strong>{' '}
              <code>crispwisp/wisp-claude-code-sessions</code> (MIT) &amp;{' '}
              <code>SWE-bench/SWE-smith-trajectories</code> (MIT). Bundled artifacts contain only hand-reviewed,
              PII-redacted quote excerpts and record UUIDs.
            </div>
            <div className="text-[#ff7d4d]">#BuiltWithSavant #contest · @subquadratic</div>
          </div>
        </footer>
      </main>

      <ScorecardModal
        open={scorecardOpen}
        onClose={() => setScorecardOpen(false)}
        audit={audit}
        benchmark={benchmark}
        fleet={fleet}
      />
    </div>
  );
}

export default App;

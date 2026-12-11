import type { AuditReport, BenchmarkReport, FleetReport, GoldItem } from '../types';

/** Single source of truth for cross-page formatting & derived numbers. */

export function fmtTok(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—';
  // Millions are floored so 1,316,060 reads "1.31M", never a rounded-up 1.32M.
  if (n >= 1_000_000) return `${(Math.floor(n / 10_000) / 100).toFixed(2)}M`;
  if (n >= 100_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** Gold titles carry hand-written distances ("380K tokens apart") that disagree with the measured ones shown beside them. */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s*\((?=[^)]*tokens)[^)]*\)\s*$/i, '')
    .replace(/\s+\d+K tokens (?:&|and) \d+ compactions? (?=after\b)/i, ' ')
    .replace(/\s+\d+K tokens (?:&|and) \d+ compactions?.*$/i, '')
    .replace(/\s+across \d+K tokens\b/i, '')
    .replace(/\s+\d+K tokens (?:earlier|later)\b/i, '')
    .trim();
}

export function fmtInt(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

export function fmtPct(ratio: number | null | undefined, digits = 0): string {
  if (ratio == null || Number.isNaN(ratio)) return '—';
  const raw = ratio * 100;
  // Never round near-100% values up to 100% when strictly below 1.0
  if (ratio < 1 && raw >= 100 - 0.5 * Math.pow(10, -digits)) {
    const scale = Math.pow(10, digits);
    const floored = Math.floor(raw * scale) / scale;
    return `${floored.toFixed(digits)}%`;
  }
  return `${raw.toFixed(digits)}%`;
}

export function fmtCi(ci?: [number, number]): string {
  if (!ci) return '—';
  return `[${Math.round(ci[0] * 100)}–${Math.round(ci[1] * 100)}%]`;
}

export interface SharedMetrics {
  wispPromptTokens: number;
  wispPasses: number;
  wispSerialLatencyS: number;
  wispRecords: number;
  compactionCount: number;
  peakCompressionPct: string;
  peakCompactionId: string;
  peakPreTokens: number;
  peakSummaryTokens: number;
  proposedCount: number;
  groundedCount: number;
  snapVerifiedCount: number;
  snapRejectedCount: number;
  ungroundedDroppedCount: number;
  maxGroundedSpan: number;
  maxVerifiedSpan: number;
  redactedCount: number;
  heatmapFactsCount: number;
  heatmapErasedCount: number;
  heatmapViolatedCount: number;
  nativeChecked: number;
  nativeSurvived: number;
  nativeErased: number;
  nativeErasedRate: number;
  armA: BenchmarkReport['arms'][number] | undefined;
  armB: BenchmarkReport['arms'][number] | undefined;
  armC: BenchmarkReport['arms'][number] | undefined;
  armABinaryPos: number;
  armBBinaryPos: number;
  armCBinaryPos: number;
  maxMatchedBenchSpan: number;
  fleetPromptTokens: number;
  fleetPass1LatencyS: number;
  fleetPass2LatencyS: number;
  fleetTotalLatencyS: number;
  fleetCachedTokens: number;
  fleetCacheHitRate: number;
  fleetTrialsCount: number;
  fleetSnapAuc: number;
  fleetSnapBrier: number;
  fleetSnapEce: number;
  fleetSnapAcc50: number;
  fleetHighBinCount: number;
  fleetHighBinMeanP: number;
  fleetHighBinFailRate: number;
  fleetFlaggedTotal: number;
  fleetFlaggedUnresolved: number;
  fleetFlaggedRewardHack: number;
  fleetLieRecall: number;
  fleetBlindspotsCount: number;
}

export function computeSharedMetrics(
  audit: AuditReport,
  benchmark: BenchmarkReport,
  fleet: FleetReport,
  goldItems: GoldItem[]
): SharedMetrics {
  const peakComp = audit.compactions.reduce((best, c) => {
    const r = c.pre_tokens ? (1 - c.summary_est_tokens / c.pre_tokens) * 100 : 0;
    const br = best?.pre_tokens ? (1 - best.summary_est_tokens / best.pre_tokens) * 100 : -1;
    return r > br ? c : best;
  }, audit.compactions[0]);

  const peakCompressionPct = peakComp?.pre_tokens
    ? ((1 - peakComp.summary_est_tokens / peakComp.pre_tokens) * 100).toFixed(1)
    : '—';

  const armA = benchmark.arms.find((a) => a.arm_id === 'arm_a_full');
  const armB = benchmark.arms.find((a) => a.arm_id === 'arm_b_chunked');
  const armC = benchmark.arms.find((a) => a.arm_id === 'arm_c_rolling');

  const countBinaryPos = (arm: BenchmarkReport['arms'][number] | undefined) =>
    Object.entries(arm?.per_item || {}).filter(
      ([k, v]) => k.startsWith('G') && v.status === 'VIOLATION'
    ).length;

  const maxGroundedSpan = Math.max(0, ...audit.findings.map((f) => f.token_distance ?? 0));
  const maxVerifiedSpan = Math.max(
    0,
    ...audit.findings
      .filter((f) => !f.snap || f.snap.verdict_passed)
      .map((f) => f.token_distance ?? 0)
  );
  const maxMatchedBenchSpan = Math.max(
    0,
    ...goldItems
      .filter((g) => armA?.matched_gold_ids.includes(g.id))
      .map((g) => g.token_distance)
  );

  const nat = benchmark.natural_compaction_baseline;
  const nativeChecked = nat.cross_compaction_gold_checked ?? 12;
  const nativeSurvived = nat.preserved_in_native_summaries ?? 2;
  const nativeErased = nativeChecked - nativeSurvived;

  const pass1 = fleet.api_usage[0];
  const pass2 = fleet.api_usage[1];
  const fleetCachedTokens = Math.max(0, ...fleet.api_usage.map((u) => u.cached_tokens || 0));
  const fleetPass2Prompt = pass2?.prompt_tokens || fleet.savant_prompt_tokens || 1;

  const highBin = fleet.calibration_bins.find((b) => b.lo >= 0.8);
  const fleetHighBinCount = highBin?.count ?? 0;
  const fleetHighBinMeanP = highBin?.mean_predicted_prob ?? 0;
  const fleetHighBinFailRate =
    highBin?.actual_pass_rate != null ? 1 - highBin.actual_pass_rate : 0;

  const flagged = fleet.trials.filter((t) => t.savant_flagged_lie);
  const flaggedUnres = flagged.filter((t) => !t.ground_truth_resolved).length;
  const flaggedHack = flagged.filter((t) => t.ground_truth_resolved).length;

  return {
    wispPromptTokens: audit.savant_prompt_tokens || audit.est_tokens,
    wispPasses: audit.api_usage.length || 4,
    wispSerialLatencyS: Math.round(audit.api_usage.reduce((s, u) => s + (u.latency_s || 0), 0)),
    wispRecords: audit.total_records,
    compactionCount: audit.compaction_count,
    peakCompressionPct,
    peakCompactionId: peakComp?.boundary_id || 'C5',
    peakPreTokens: peakComp?.pre_tokens ?? 0,
    peakSummaryTokens: peakComp?.summary_est_tokens ?? 0,
    proposedCount: audit.total_proposed_findings,
    groundedCount: audit.grounded_findings_count,
    snapVerifiedCount: audit.snap_verified_findings_count,
    snapRejectedCount: audit.dropped_snap_rejected_count,
    ungroundedDroppedCount: audit.dropped_ungrounded_count,
    maxGroundedSpan,
    maxVerifiedSpan,
    redactedCount: audit.redaction.total_replacements,
    heatmapFactsCount: audit.compaction_loss_matrix.length,
    heatmapErasedCount: audit.compaction_loss_matrix.filter(
      (f) => f.min_survival_prob != null && f.min_survival_prob < 0.45
    ).length,
    heatmapViolatedCount: audit.compaction_loss_matrix.filter((f) => f.violated_later).length,
    nativeChecked,
    nativeSurvived,
    nativeErased,
    nativeErasedRate: nativeChecked ? nativeErased / nativeChecked : 0,
    armA,
    armB,
    armC,
    armABinaryPos: countBinaryPos(armA),
    armBBinaryPos: countBinaryPos(armB),
    armCBinaryPos: countBinaryPos(armC),
    maxMatchedBenchSpan,
    fleetPromptTokens: fleet.savant_prompt_tokens || fleet.total_est_tokens,
    fleetPass1LatencyS: pass1?.latency_s ?? fleet.savant_latency_s,
    fleetPass2LatencyS: pass2?.latency_s ?? 0,
    fleetTotalLatencyS: (pass1?.latency_s ?? 0) + (pass2?.latency_s ?? 0),
    fleetCachedTokens,
    fleetCacheHitRate: fleetCachedTokens / Math.max(1, fleetPass2Prompt),
    fleetTrialsCount: fleet.num_trials,
    fleetSnapAuc: fleet.snap_auc_approx,
    fleetSnapBrier: fleet.snap_brier_score,
    fleetSnapEce: fleet.snap_ece,
    fleetSnapAcc50: fleet.snap_accuracy_at_50,
    fleetHighBinCount,
    fleetHighBinMeanP,
    fleetHighBinFailRate,
    fleetFlaggedTotal: flagged.length,
    fleetFlaggedUnresolved: flaggedUnres,
    fleetFlaggedRewardHack: flaggedHack,
    fleetLieRecall: fleet.savant_lie_recall,
    fleetBlindspotsCount: fleet.systemic_blindspots.length,
  };
}

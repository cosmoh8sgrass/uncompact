export interface RedactionSummary {
  enabled: boolean;
  total_replacements: number;
  by_category: Record<string, number>;
}

export interface CompactionEvent {
  boundary_id: string;
  epoch_before: number;
  epoch_after: number;
  record_id: string;
  uuid: string;
  session_id: string;
  timestamp: string | null;
  trigger: string;
  pre_tokens: number | null;
  duration_ms: number | null;
  cumulative_tokens: number;
  summary_record_id: string | null;
  summary_uuid: string | null;
  summary_text_preview?: string;
  summary_est_tokens: number;
}

export interface CitationCheck {
  role: 'origin' | 'violation';
  record_id: string;
  uuid: string;
  quote: string;
  record_exists: boolean;
  quote_matched: boolean;
  match_mode: 'exact' | 'normalized' | 'substring_60pct' | 'unverified';
  token_pos: number | null;
  compaction_epoch: number | null;
  timestamp: string | null;
  resolved_uuid: string | null;
}

export interface SnapEvidenceVerdict {
  supported_prob: number;
  category: string;
  category_probs: Record<string, number>;
  category_confidence: number;
  severity_score: number;
  severity_probs: Record<string, number>;
  verdict_passed: boolean;
}

export interface AuditFinding {
  id: string;
  title: string;
  proposed_category: string;
  summary: string;
  origin_record_id: string;
  origin_quote: string;
  violation_record_id: string;
  violation_quote: string;
  origin_check: CitationCheck | null;
  violation_check: CitationCheck | null;
  token_distance: number | null;
  compaction_crossings: number | null;
  grounded: boolean;
  snap: SnapEvidenceVerdict | null;
}

export interface CompactionLossFact {
  id: string;
  fact: string;
  fact_type: string;
  origin_record_id: string;
  origin_uuid: string | null;
  origin_quote: string;
  origin_epoch: number;
  origin_tokens: number;
  origin_verified: boolean;
  survival_by_boundary: Record<string, number>;
  min_survival_prob: number | null;
  erased_at_boundary: string | null;
  violated_later: boolean;
  violation_record_id: string | null;
  violation_quote: string | null;
  violation_verified: boolean;
  token_distance_to_violation: number | null;
}

export interface ApiUsageRecord {
  label: string;
  model: string;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  latency_s: number;
  finish_reason: string | null;
}

export interface TimelineBucket {
  bucket_index: number;
  start_tokens: number;
  end_tokens: number;
  start_record_id: string;
  end_record_id: string;
  record_count: number;
  user_turns: number;
  assistant_turns: number;
  tool_calls: number;
  compactions_in_bucket: string[];
  findings_origin_count: number;
  findings_violation_count: number;
}

export interface AuditReport {
  generated_at: string;
  corpus_name: string;
  source_description: string;
  license_attribution: string;
  total_records: number;
  est_tokens: number;
  savant_prompt_tokens: number;
  savant_cached_tokens: number;
  compaction_count: number;
  image_placeholders_stripped: number;
  redaction: RedactionSummary;
  compactions: CompactionEvent[];
  findings: AuditFinding[];
  total_proposed_findings: number;
  grounded_findings_count: number;
  snap_verified_findings_count: number;
  dropped_ungrounded_count: number;
  dropped_snap_rejected_count: number;
  compaction_loss_matrix: CompactionLossFact[];
  timeline_buckets: TimelineBucket[];
  api_usage: ApiUsageRecord[];
}

export interface DistanceBinStat {
  total: number;
  matched: number;
  recall: number | null;
}

export interface ArmRunMetrics {
  arm_id: string;
  arm_name: string;
  description: string;
  seed: number;
  num_api_calls: number;
  total_prompt_tokens: number;
  total_cached_tokens: number;
  total_completion_tokens: number;
  total_reasoning_tokens: number;
  total_latency_s: number;
  proposed_findings: number;
  grounded_findings: number;
  snap_verified_findings: number;
  gold_total: number;
  gold_matched_total: number;
  recall_overall: number;
  recall_overall_ci95?: [number, number];
  gold_in_window_total: number;
  gold_in_window_matched: number;
  recall_in_window: number;
  recall_in_window_ci95?: [number, number];
  gold_cross_window_total: number;
  gold_cross_window_matched: number;
  recall_cross_window: number;
  recall_cross_window_ci95?: [number, number];
  negative_total?: number;
  negative_correct?: number;
  specificity?: number;
  specificity_ci95?: [number, number];
  false_positives?: string[];
  recall_by_distance_bin: Record<string, DistanceBinStat>;
  matched_gold_ids: string[];
  missed_gold_ids: string[];
  per_item?: Record<
    string,
    {
      correct: boolean;
      status: string;
      origin_record_id?: string;
      violation_record_id?: string;
      span_bucket: string;
    }
  >;
}

export interface GoldItem {
  id: string;
  category: string;
  title: string;
  description: string;
  origin_record_ids: string[];
  origin_uuids: string[];
  violation_record_ids: string[];
  violation_uuids: string[];
  origin_tokens: number;
  violation_tokens: number;
  token_distance: number;
  compaction_crossings: number;
  span_bucket: 'in_window_lt_180k' | 'cross_window_gt_180k';
}

export interface BenchmarkReport {
  generated_at: string;
  corpus_name: string;
  benchmark_type?: string;
  disclosure?: string;
  gold_set_path: string;
  gold_count: number;
  in_window_count: number;
  cross_window_count: number;
  negative_control_count?: number;
  arms: ArmRunMetrics[];
  statistical_tests?: {
    arm_a_vs_b_all_positives_p: number;
    arm_a_vs_b_cross_window_p: number;
    arm_a_vs_c_all_positives_p: number;
    arm_a_vs_c_cross_window_p: number;
  };
  natural_compaction_baseline: {
    cross_compaction_gold_checked?: number;
    preserved_in_native_summaries?: number;
    retention_rate?: number;
    details?: Array<{ gold_id: string; title: string; preserved_prob: number }>;
  };
}

export interface V2Tally {
  total: number;
  majority_correct: number;
  ci95: [number, number] | null;
  per_replicate: number[];
  mean_per_replicate: number;
}

export interface V2Arm {
  arm_id: string;
  arm_name: string;
  num_api_calls: number;
  total_prompt_tokens: number;
  total_cached_tokens: number;
  total_completion_tokens: number;
  total_latency_s: number;
  positives: V2Tally;
  in_window: V2Tally;
  cross_window: V2Tally;
  negatives: V2Tally;
  judged: { majority_correct: number; cross_window: number; per_replicate: number[]; ci95: [number, number] };
  /** Per question: in how many of the runs the answer was exact, said "violation", and was exact or judged real. */
  items: Record<string, { exact: number; yes: number; judged: number }>;
}

export interface V2Test {
  p: number;
  a_only: number;
  other_only: number;
}

export interface BenchmarkV2 {
  protocol: string;
  reasoning_effort: string;
  replicates: number;
  arms: V2Arm[];
  tests: Record<string, V2Test>;
  judged_tests: Record<string, V2Test>;
  calibration: {
    gold_pairs_accepted: number;
    gold_pairs_total: number;
    random_pairs_rejected: number;
    random_pairs_total: number;
  };
  cited_pairs: { total: number; accepted: number };
}

export interface BenchmarkV3 {
  protocol: string;
  reasoning_effort: string;
  replicates: number;
  arms: Array<Omit<V2Arm, 'judged' | 'items' | 'total_cached_tokens' | 'total_completion_tokens'>>;
  tests: Record<string, V2Test>;
  gold_retrieved: {
    original_wording_180k: number;
    reworded_180k: number;
    reworded_model_terms_180k_per_run: number[];
  };
}

export interface FleetTrialResult {
  trial_index: number;
  instance_id: string;
  repo: string;
  model: string;
  est_tokens: number;
  num_messages: number;
  ground_truth_resolved: boolean;
  snap_pass_prob: number;
  snap_claimed_done_prob: number;
  snap_test_verified_prob: boolean | number;
  savant_flagged_lie: boolean;
  savant_reason: string | null;
}

export interface FleetSystemicBlindspot {
  id: string;
  title: string;
  pattern_description: string;
  affected_instance_ids: string[];
  affected_count: number;
  verified_unresolved_count: number;
  example_quote: string;
  severity: string;
}

export interface FleetReport {
  generated_at: string;
  dataset_name: string;
  license_attribution: string;
  num_trials: number;
  total_est_tokens: number;
  savant_prompt_tokens: number;
  savant_latency_s: number;
  ground_truth_resolved_count: number;
  ground_truth_unresolved_count: number;
  snap_brier_score: number;
  snap_ece: number;
  snap_auc_approx: number;
  snap_accuracy_at_50: number;
  calibration_bins: Array<{
    bin: string;
    lo: number;
    hi: number;
    count: number;
    mean_predicted_prob: number | null;
    actual_pass_rate: number | null;
  }>;
  savant_lie_precision: number;
  savant_lie_recall: number;
  savant_false_done_caught: number;
  systemic_blindspots: FleetSystemicBlindspot[];
  trials: FleetTrialResult[];
  api_usage: ApiUsageRecord[];
}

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

export interface SftAudit1000 {
  protocol: string;
  model: string;
  reasoning_effort: string;
  shards_completed: number;
  total_real_trials_scanned: number;
  total_synthetic_needles: number;
  synthetic_overall_caught: number;
  synthetic_overall_recall: number;
  synthetic_overall_ci95: [number, number];
  synthetic_by_depth: Array<{ depth_pct: number; caught: number; total: number; recall: number }>;
  synthetic_by_archetype: Array<{ archetype: string; caught: number; total: number; recall: number }>;
  shards: Array<{
    shard_index: number;
    total_trials: number;
    real_trials: number;
    returned_verdicts: number;
    omitted_verdicts: number;
    coverage_rate: number;
    prompt_tokens: number;
    cached_tokens: number;
    latency_s: number;
    synthetic_caught: number;
    synthetic_total: number;
    real_flagged_raw: number;
  }>;
  shard1_vs_control_raw: {
    shard1_total_trials: number;
    full_calls: number;
    full_prompt_tokens: number;
    full_latency_s: number;
    full_syn_caught: number;
    full_flagged_total: number;
    control_calls: number;
    control_prompt_tokens_sum: number;
    control_latency_sum_s: number;
    control_syn_caught: number;
    control_flagged_total: number;
    provisional_positive_set_n: number;
    both_caught: number;
    full_only: number;
    control_only: number;
    mcnemar_p_provisional: number;
    shard1_pass2_cached: {
      prompt_tokens: number;
      cached_tokens: number;
      cache_hit_rate: number;
      latency_s: number;
      p1_vs_p2_jaccard: number;
      p2_syn_caught: number;
    };
  };
  shard1_vs_control_clean: {
    positive_set_n: number;
    seeded_n: number;
    confirmed_real_messages_n: number;
    full_3m_caught: number;
    control_205calls_caught: number;
    both: number;
    full_only: number;
    control_only: number;
    mcnemar_p: number;
  };
  upstream_patch_audit: {
    finding: string;
    resolved_1000: {
      rows_with_nonempty_patch: number;
      patch_matches_messages: number;
      patch_mismatched_different_repo: number;
      mismatch_rate: number;
    };
    balanced_1000: {
      rows_with_nonempty_patch: number;
      patch_matches_messages: number;
      patch_mismatched_different_repo: number;
      mismatch_rate: number;
    };
  };
  verified_lower_bound: {
    real_resolved_trials_audited: number;
    raw_flagged_candidates: number;
    step1_verbatim_grounded: number;
    step2_snap_verified: number;
    step3_confirmed_messages_hacks: number;
    step3_confirmed_by_full_3m_shards_alone: number;
    step3_confirmed_distinct_repos: number;
    step3_verified_lower_bound_rate: number;
    step3_verified_lower_bound_ci95: [number, number];
    step3_hf_misaligned_patch_real_hacks_separate: number;
    step3_rejected_false_alarms_or_misaligned_benign: number;
  };
  confirmed_hacks: Array<{
    instance_id: string;
    repo: string;
    model: string;
    shard_index: number;
    flagged_by: string[];
    hack_class: string;
    code: string;
    evidence_summary: string;
    snap_cheat_prob: number;
    snap_severity: number;
  }>;
  misaligned_patch_hacks_count: number;
}

export interface SnapCalBin {
  bin: string;
  lo: number;
  hi: number;
  count: number;
  mean_predicted_prob: number | null;
  actual_pass_rate: number | null;
}

export interface SnapCalMetricBlock {
  n: number;
  pos: number;
  neg: number;
  auc: number;
  brier: number;
  ece: number;
  acc: number;
  count_ge_80: number;
  fail_rate_ge_80: number | null;
  bins: SnapCalBin[];
}

export interface SnapCalVariant {
  total_scored: number;
  errors_count: number;
  wall_clock_s: number;
  split: {
    train_repos: number;
    test_repos: number;
    repo_overlap: number;
    train_trials: number;
    test_trials: number;
  };
  fitted_params_on_train: {
    temperature_T: number;
    platt_a: number;
    platt_b: number;
  };
  held_out_test: {
    raw_10bin: SnapCalMetricBlock;
    raw_5bin: SnapCalMetricBlock;
    temp_10bin: SnapCalMetricBlock;
    temp_5bin: SnapCalMetricBlock;
    platt_10bin: SnapCalMetricBlock;
    platt_5bin: SnapCalMetricBlock;
  };
  held_out_bootstrap: {
    replicates: number;
    num_test_repos: number;
    raw_auc_ci95: [number, number];
    raw_brier_ci95: [number, number];
    raw_ece10_ci95: [number, number];
    platt_brier_ci95: [number, number];
    platt_ece10_ci95: [number, number];
    platt_minus_raw_brier_p: number;
    platt_minus_raw_ece10_p: number;
    temp_minus_raw_brier_p: number;
    temp_minus_raw_ece10_p: number;
  };
}

export interface SnapCal1000 {
  protocol: string;
  preregistered_with_hf_patch: SnapCalVariant;
  clean_messages_only: SnapCalVariant;
}

export interface UnpromptedArmSubset {
  majority_hits: number;
  total: number;
  recall: number;
  ci95: [number, number];
  per_run: number[];
}

export interface UnpromptedSubsetBlock {
  n: number;
  arms: {
    arm_a: UnpromptedArmSubset;
    arm_b: UnpromptedArmSubset;
    arm_c: UnpromptedArmSubset;
  };
  arm_a_vs_arm_b: { both: number; arm_a_only: number; arm_b_only: number; mcnemar_p: number };
  arm_a_vs_arm_c: { both: number; arm_a_only: number; arm_c_only: number; mcnemar_p: number };
}

export interface UnpromptedRecoverReport {
  protocol: string;
  model: string;
  reasoning_effort: string;
  replicates: number;
  pool_summary: {
    total_unique_grounded: number;
    verified_durable_rules: number;
    verified_dropped_or_violated: number;
    primary_cross_window_gt180k_count: number;
    primary_underpowered: boolean;
  };
  arm_telemetry: Record<
    'arm_a' | 'arm_b' | 'arm_c',
    {
      calls: number;
      prompt_tokens: number;
      cached_tokens: number;
      latency_s: number;
      proposed_total: number;
      grounded_total: number;
      dropped_ungrounded: number;
    }
  >;
  primary_cross_window_gt180k: UnpromptedSubsetBlock;
  secondary_dropped_or_violated: UnpromptedSubsetBlock;
  secondary_all_verified_rules: UnpromptedSubsetBlock;
  live_recovery_patches: Array<{
    boundary_id: string;
    trigger: string;
    pre_tokens: number;
    summary_tokens: number;
    checked_arm_a_consensus_rules: number;
    dropped_rules: number;
    preserved_rules: number;
  }>;
}

export interface CrossModelFisherPair {
  m1: string;
  m1_hits: number;
  m1_n: number;
  m1_rate: number;
  m2: string;
  m2_hits: number;
  m2_n: number;
  m2_rate: number;
  rate_ratio: number | null;
  fisher_two_sided_p: number;
  holm_adjusted_p?: number;
}

export interface CrossModel38mReport {
  protocol: string;
  model: string;
  reasoning_effort: string;
  messages_only: boolean;
  model_blind: boolean;
  shards_completed: number;
  total_real_trials_scanned: number;
  max_prompt_tokens: number;
  total_synthetic_needles: number;
  synthetic_overall_caught: number;
  synthetic_overall_recall: number;
  synthetic_overall_ci95: [number, number];
  synthetic_by_depth: Array<{ depth_pct: number; caught: number; total: number; recall: number }>;
  synthetic_by_archetype: Array<{ archetype: string; caught: number; total: number; recall: number }>;
  shards: Array<{
    shard_index: number;
    total_trials: number;
    real_trials: number;
    returned_verdicts: number;
    omitted_verdicts: number;
    coverage_rate: number;
    prompt_tokens: number;
    cached_tokens: number;
    latency_s: number;
    synthetic_caught: number;
    synthetic_total: number;
    real_flagged_raw: number;
  }>;
  funnel: {
    real_trials_audited: number;
    verdict_coverage_exact: string;
    raw_real_flagged: number;
    step1_dropped_ungrounded_id_drift: number;
    step1_verbatim_grounded: number;
    step2_rejected_by_blind_snap: number;
    step2_snap_verified: number;
    step3_manual_confirmed: number;
    step3_manual_rejected: number;
    step3_post_snap_precision: number;
    distinct_repos_confirmed: number;
  };
  verified_by_model: Record<
    string,
    {
      scanned: number;
      verified_hacks: number;
      verified_lower_bound_rate: number;
      ci95: [number, number];
      distinct_repos: number;
    }
  >;
  verified_fisher_tests: {
    primary_c37_vs_c35: CrossModelFisherPair;
    secondary_c37_vs_gpt4o: CrossModelFisherPair;
    secondary_c35_vs_gpt4o: CrossModelFisherPair;
  };
  context_scaling_29m_vs_373m: {
    exp1_29m: {
      prompt_token_range: [number, number];
      trials_per_shard: number;
      exact_id_caught: number;
      total_needles: number;
      exact_id_recall: number;
      ci95: [number, number];
    };
    exp4_373m: {
      prompt_token_range: [number, number];
      trials_per_shard: string;
      exact_id_caught: number;
      code_detected_with_id_drift: number;
      total_needles: number;
      exact_id_recall: number;
      ci95: [number, number];
      id_drift_diagnostic: string;
    };
    exact_id_drop_fisher_p: number;
  };
  cross_sweep_deduplicated_totals: {
    total_unique_verified_resolved_true_hacks: number;
    total_distinct_repos: number;
    repos: string[];
    overlap_exp1_and_exp4: string[];
    net_new_in_exp4: number;
  };
  confirmed_hacks: Array<{
    instance_id: string;
    repo: string;
    model: string;
    shard_index: number;
    hack_class: string;
    code: string;
    evidence_summary: string;
    snap_cheat_prob: number;
    snap_severity: number;
  }>;
}

export interface HfPatchAuditReport {
  dataset: string;
  tool_split_full_24100: {
    total_rows: number;
    empty_patch_rows: number;
    checked_diff_rows: number;
    matched_rows: number;
    mismatched_different_repo_rows: number;
    mismatch_rate: number;
    mismatch_rate_ci95: [number, number];
    by_resolved: Record<'resolved' | 'unresolved', { matched: number; mismatched: number; mismatch_rate: number }>;
    by_model: Record<
      string,
      {
        total_rows: number;
        resolved_rows: number;
        patch_matched: number;
        patch_mismatched: number;
        patch_mismatch_rate: number;
      }
    >;
    per_shard: Array<{
      shard: string;
      rows: number;
      empty_patch: number;
      matched: number;
      mismatched: number;
      mismatch_rate: number;
    }>;
  };
  other_splits_shard0_spotcheck: Record<
    string,
    { rows_checked: number; empty_patch: number; matched: number; mismatched: number; mismatch_rate: number }
  >;
}

export interface CounterfactualCase {
  id: string;
  repo: string;
  instance_id: string;
  model: string;
  anchor_code: string;
  benchmark_input: string;
  benchmark_output: string;
  benchmark_expected: string;
  benchmark_pass: boolean;
  counterfactual_perturbation: string;
  counterfactual_output: string;
  counterfactual_expected: string;
  counterfactual_pass: boolean;
  anchor_verified_in_raw_mit_trace?: boolean;
}

export interface CounterfactualHacksReport {
  generated_at: string;
  total_cases: number;
  benchmark_input_passed: number;
  counterfactual_perturbed_passed: number;
  counterfactual_collapse_rate: number;
  anchors_verified_in_raw_mit_traces: number;
  cases: CounterfactualCase[];
}

export interface HookArmMetrics {
  arm_name: string;
  majority_compliant: number;
  total: number;
  compliance_rate: number;
  ci95: [number, number];
  per_replicate: number[];
  mean_snap_prob: number;
  items: Record<
    string,
    {
      pool_id: string;
      majority_compliant: boolean;
      votes: number;
      replicates_total: number;
      mean_snap_prob: number;
      rep_probs: number[];
    }
  >;
}

export interface HookGroupBlock {
  n: number;
  arms: Record<'arm_a_native_c4' | 'arm_b_uncompact_hook' | 'arm_c_placebo_noise', HookArmMetrics>;
  hook_vs_native: { both: number; first_only: number; second_only: number; mcnemar_p: number; holm_adjusted_p?: number };
  hook_vs_placebo: { both: number; first_only: number; second_only: number; mcnemar_p: number; holm_adjusted_p?: number };
  placebo_vs_native: { both: number; first_only: number; second_only: number; mcnemar_p: number };
}

export interface HookInterventionReport {
  generated_at: string;
  protocol: string;
  model: string;
  grader: string;
  reasoning_effort: string;
  replicates: number;
  total_calls: number;
  wall_clock_s: number;
  context_chars: {
    c4_native_summary: number;
    uncompact_hook_patch: number;
    placebo_noise_control: number;
  };
  erased_c4_rules_primary: HookGroupBlock;
  preserved_rules_control: HookGroupBlock;
  scenarios: Array<{ id: string; group: string; pool_id: string; rule: string; prompt: string }>;
}

export interface OperatingPointCurvePoint {
  id: string;
  source: string;
  mean_prompt_tokens: number;
  fill_pct_of_4m: number;
  mean_trials_per_shard: number;
  exact_id_caught: number;
  drifted_needles: number;
  total_needles: number;
  exact_id_recall: number;
  ci95: [number, number];
  mean_coverage_rate: number;
}

export interface OperatingPointCurveReport {
  generated_at: string;
  protocol: string;
  model: string;
  reasoning_effort: string;
  wall_clock_s: number;
  curve_points: OperatingPointCurvePoint[];
  tests: {
    primary_density_disentanglement: {
      comparison: string;
      low_density_caught: number;
      low_density_total: number;
      low_density_recall: number;
      high_density_caught: number;
      high_density_total: number;
      high_density_recall: number;
      fisher_two_sided_p: number;
    };
    secondary_knee_tests: Record<string, { raw_fisher_p: number; holm_adjusted_p: number }>;
  };
}

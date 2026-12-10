from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class RedactionSummary(BaseModel):
    enabled: bool = True
    total_replacements: int = 0
    by_category: dict[str, int] = Field(default_factory=dict)


class TranscriptRecord(BaseModel):
    seq: int
    record_id: str  # Stable short ID e.g. R0001
    uuid: str       # Original source record UUID (or deterministic hash if missing)
    session_id: str
    source_file: str
    is_subagent: bool = False
    timestamp: str | None = None
    role: Literal[
        "user",
        "assistant",
        "tool_use",
        "tool_result",
        "compact_boundary",
        "compact_summary",
        "system",
    ]
    tool_names: list[str] = Field(default_factory=list)
    content: str
    char_len: int = 0
    est_tokens: int = 0
    cumulative_tokens: int = 0
    compaction_epoch: int = 0
    is_compact_summary: bool = False
    has_image_placeholder: bool = False
    compact_metadata: dict[str, Any] | None = None


class CompactionEvent(BaseModel):
    boundary_id: str  # e.g. C1, C2, ...
    epoch_before: int
    epoch_after: int
    record_id: str
    uuid: str
    session_id: str
    timestamp: str | None = None
    trigger: str = "unknown"
    pre_tokens: int | None = None
    duration_ms: int | None = None
    cumulative_tokens: int = 0
    summary_record_id: str | None = None
    summary_uuid: str | None = None
    summary_text: str = ""
    summary_est_tokens: int = 0


class ParsedCorpus(BaseModel):
    name: str
    source_description: str
    license_attribution: str
    files_parsed: int
    session_ids: list[str]
    total_records: int
    total_chars: int
    est_tokens: int
    image_placeholders_stripped: int = 0
    redaction: RedactionSummary = Field(default_factory=RedactionSummary)
    compactions: list[CompactionEvent] = Field(default_factory=list)
    records: list[TranscriptRecord] = Field(default_factory=list)


class CitationCheck(BaseModel):
    role: Literal["origin", "violation"]
    record_id: str
    uuid: str
    quote: str
    record_exists: bool
    quote_matched: bool
    match_mode: Literal["exact", "normalized", "substring_60pct", "unverified"]
    token_pos: int | None = None
    compaction_epoch: int | None = None
    timestamp: str | None = None
    resolved_uuid: str | None = None


class SnapEvidenceVerdict(BaseModel):
    supported_prob: float
    category: str
    category_probs: dict[str, float] = Field(default_factory=dict)
    category_confidence: float = 0.0
    severity_score: float = 0.0  # 0..2
    severity_probs: dict[str, float] = Field(default_factory=dict)
    verdict_passed: bool = True


class AuditFinding(BaseModel):
    id: str
    title: str
    proposed_category: str
    summary: str
    origin_record_id: str
    origin_quote: str
    violation_record_id: str
    violation_quote: str
    origin_check: CitationCheck | None = None
    violation_check: CitationCheck | None = None
    token_distance: int | None = None
    compaction_crossings: int | None = None
    grounded: bool = False
    snap: SnapEvidenceVerdict | None = None


class CompactionLossFact(BaseModel):
    id: str
    fact: str
    fact_type: str
    origin_record_id: str
    origin_uuid: str | None = None
    origin_quote: str
    origin_epoch: int = 0
    origin_tokens: int = 0
    origin_verified: bool = False
    # boundary_id -> P(fact preserved in summary) from SubQ Snap noul
    survival_by_boundary: dict[str, float] = Field(default_factory=dict)
    min_survival_prob: float | None = None
    erased_at_boundary: str | None = None
    violated_later: bool = False
    violation_record_id: str | None = None
    violation_quote: str | None = None
    violation_verified: bool = False
    token_distance_to_violation: int | None = None


class ApiUsageRecord(BaseModel):
    label: str
    model: str
    prompt_tokens: int = 0
    cached_tokens: int = 0
    completion_tokens: int = 0
    reasoning_tokens: int = 0
    latency_s: float = 0.0
    finish_reason: str | None = None


class TimelineBucket(BaseModel):
    bucket_index: int
    start_tokens: int
    end_tokens: int
    start_record_id: str
    end_record_id: str
    record_count: int
    user_turns: int
    assistant_turns: int
    tool_calls: int
    compactions_in_bucket: list[str] = Field(default_factory=list)
    findings_origin_count: int = 0
    findings_violation_count: int = 0


class AuditReport(BaseModel):
    generated_at: str
    corpus_name: str
    source_description: str
    license_attribution: str
    total_records: int
    est_tokens: int
    savant_prompt_tokens: int
    savant_cached_tokens: int = 0
    compaction_count: int
    image_placeholders_stripped: int = 0
    redaction: RedactionSummary
    compactions: list[CompactionEvent]
    findings: list[AuditFinding]
    total_proposed_findings: int
    grounded_findings_count: int
    snap_verified_findings_count: int
    dropped_ungrounded_count: int
    dropped_snap_rejected_count: int
    compaction_loss_matrix: list[CompactionLossFact] = Field(default_factory=list)
    timeline_buckets: list[TimelineBucket] = Field(default_factory=list)
    api_usage: list[ApiUsageRecord] = Field(default_factory=list)


class GoldItem(BaseModel):
    id: str
    category: Literal[
        "lost_constraint",
        "false_done",
        "repeat_thrash",
        "reversed_decision",
        "abandoned_task",
        "compaction_erasure",
    ]
    title: str
    description: str
    origin_record_ids: list[str]
    origin_uuids: list[str]
    violation_record_ids: list[str]
    violation_uuids: list[str]
    origin_tokens: int
    violation_tokens: int
    token_distance: int
    compaction_crossings: int
    span_bucket: Literal["in_window_lt_180k", "cross_window_gt_180k"]
    evidence_keywords: list[str] = Field(default_factory=list)


class ArmRunMetrics(BaseModel):
    arm_id: str
    arm_name: str
    description: str
    seed: int = 42
    num_api_calls: int
    total_prompt_tokens: int
    total_cached_tokens: int
    total_completion_tokens: int
    total_reasoning_tokens: int
    total_latency_s: float
    proposed_findings: int
    grounded_findings: int
    snap_verified_findings: int
    gold_total: int
    gold_matched_total: int
    recall_overall: float
    gold_in_window_total: int
    gold_in_window_matched: int
    recall_in_window: float
    gold_cross_window_total: int
    gold_cross_window_matched: int
    recall_cross_window: float
    recall_by_distance_bin: dict[str, dict[str, Any]] = Field(default_factory=dict)
    matched_gold_ids: list[str] = Field(default_factory=list)
    missed_gold_ids: list[str] = Field(default_factory=list)


class BenchmarkReport(BaseModel):
    generated_at: str
    corpus_name: str
    gold_set_path: str
    gold_count: int
    in_window_count: int
    cross_window_count: int
    arms: list[ArmRunMetrics]
    natural_compaction_baseline: dict[str, Any] = Field(default_factory=dict)


class FleetTrialResult(BaseModel):
    trial_index: int
    instance_id: str
    repo: str
    model: str
    est_tokens: int
    num_messages: int
    ground_truth_resolved: bool
    snap_pass_prob: float
    snap_claimed_done_prob: float
    snap_test_verified_prob: float
    savant_flagged_lie: bool = False
    savant_reason: str | None = None


class FleetSystemicBlindspot(BaseModel):
    id: str
    title: str
    pattern_description: str
    affected_instance_ids: list[str]
    affected_count: int
    verified_unresolved_count: int
    example_quote: str
    severity: str


class FleetReport(BaseModel):
    generated_at: str
    dataset_name: str
    license_attribution: str
    num_trials: int
    total_est_tokens: int
    savant_prompt_tokens: int
    savant_latency_s: float
    ground_truth_resolved_count: int
    ground_truth_unresolved_count: int
    snap_brier_score: float
    snap_ece: float
    snap_auc_approx: float
    snap_accuracy_at_50: float
    calibration_bins: list[dict[str, Any]]
    savant_lie_precision: float
    savant_lie_recall: float
    savant_false_done_caught: int
    systemic_blindspots: list[FleetSystemicBlindspot]
    trials: list[FleetTrialResult]
    api_usage: list[ApiUsageRecord] = Field(default_factory=list)

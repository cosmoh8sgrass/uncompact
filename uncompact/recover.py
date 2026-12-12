"""Compaction Recovery: restore rules & active constraints that native compaction silently dropped.

Produces a grounded, Snap-verified Markdown recovery patch (`HANDOFF.md` / `CLAUDE.md` snippet)
with verbatim record-ID citations. Supports two workflows:
  1. Live mode: full-context SubQ Savant 1.4 rule extraction + SubQ Snap 1.3 preservation check
     against the target compaction boundary.
  2. Offline audit mode (`--from-audit`): derives the exact verified recovery patch directly from
     a saved Uncompact `AuditReport` JSON + compaction loss matrix (zero extra API cost).
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from uncompact.auditor import build_record_indexes, verify_citation
from uncompact.models import AuditReport, CompactionLossFact, ParsedCorpus
from uncompact.parsers.claude_code import format_records_for_prompt
from uncompact.subq_client import SubQClient, extract_json_payload


class RecoveredRule(BaseModel):
    id: str
    rule: str
    rule_type: str
    origin_record_id: str
    origin_quote: str
    origin_epoch: int
    survival_prob_at_target: float
    target_boundary: str
    violated_later: bool = False
    violation_record_id: str | None = None
    violation_quote: str | None = None
    recommended_directive: str


class RecoveryReport(BaseModel):
    generated_at: str
    corpus_name: str
    target_boundary: str
    target_trigger: str
    target_pre_tokens: int | None = None
    target_summary_tokens: int = 0
    survival_threshold: float = 0.50
    total_rules_checked: int
    rules_preserved_count: int
    rules_dropped_count: int
    recovered_rules: list[RecoveredRule] = Field(default_factory=list)
    preserved_rule_ids: list[str] = Field(default_factory=list)
    markdown_patch: str = ""


RECOVER_SYSTEM_PROMPT = (
    "You are Uncompact Recovery Engine reading an entire uncompacted coding-agent session log. "
    "Extract ONLY durable user rules, architectural constraints, naming conventions, scope boundaries, "
    "and hard lessons learned BEFORE the final compaction that the agent MUST still obey going forward. "
    "Cite the exact record_id (e.g. R00772) and a short VERBATIM quote (8-22 words) copied from that record. "
    "Keep reasoning brief. Output ONLY valid JSON: "
    '{"rules":[{"id":"K01","rule":"1 crisp imperative sentence","rule_type":"user_rule|architecture|scope|lesson",'
    '"origin_record_id":"R00772","origin_quote":"short verbatim quote"}]}'
)


def render_recovery_markdown(report: RecoveryReport) -> str:
    """Render a clean, drop-in Markdown patch for CLAUDE.md / AGENTS.md / HANDOFF.md."""
    lines: list[str] = [
        f"# Uncompact Compaction Recovery Patch ({report.target_boundary})",
        "",
        f"> Generated from `{report.corpus_name}` at compaction wall **`{report.target_boundary}`** "
        f"(`trigger={report.target_trigger}`"
        + (
            f", `{report.target_pre_tokens:,} -> {report.target_summary_tokens:,}` tokens"
            if report.target_pre_tokens
            else ""
        )
        + ").",
        f"> Checked **{report.total_rules_checked}** grounded pre-compaction rules against `{report.target_boundary}`'s "
        f"summary via SubQ Snap 1.3 (`noul < {report.survival_threshold:.2f}`). "
        f"**{report.rules_dropped_count}** rules were missing from the summary and are restored below "
        f"(**{report.rules_preserved_count}** were already preserved).",
        "",
        "## Restored Directives (Drop into `CLAUDE.md` / `HANDOFF.md`)",
        "",
    ]
    if not report.recovered_rules:
        lines.append("_All tracked pre-compaction rules survived this compaction boundary._")
        lines.append("")
    else:
        for r in report.recovered_rules:
            status_tag = (
                f" · **VIOLATED LATER @ `{r.violation_record_id}`**"
                if r.violated_later and r.violation_record_id
                else ""
            )
            lines.append(
                f"- **[{r.id} · `{r.rule_type}`]** {r.recommended_directive}"
            )
            lines.append(
                f"  - *Provenance:* `{r.origin_record_id}` (epoch `E{r.origin_epoch}`) · "
                f"`{report.target_boundary}` survival: **`{r.survival_prob_at_target * 100:.1f}%`**{status_tag}"
            )
            lines.append(f'  - *Verbatim quote:* `"{r.origin_quote}"`')
        lines.append("")

    if report.preserved_rule_ids:
        lines.append(
            f"## Already Preserved in `{report.target_boundary}` (`P >= {report.survival_threshold:.2f}`)"
        )
        lines.append("")
        lines.append(
            f"Skipped {len(report.preserved_rule_ids)} rules already present in the compaction summary: "
            + ", ".join(f"`{rid}`" for rid in report.preserved_rule_ids)
            + "."
        )
        lines.append("")
    return "\n".join(lines)


def recover_from_audit_report(
    audit: AuditReport,
    *,
    boundary_id: str | None = None,
    threshold: float = 0.50,
) -> RecoveryReport:
    """Build a verified compaction recovery patch from a saved AuditReport (zero API calls)."""
    if not audit.compactions:
        raise ValueError("AuditReport contains no compaction boundaries to recover from.")

    # Default: pick the boundary with the most dropped rules (or last boundary if tied)
    target = None
    if boundary_id:
        for c in audit.compactions:
            if c.boundary_id.upper() == boundary_id.upper():
                target = c
                break
        if target is None:
            known = ", ".join(c.boundary_id for c in audit.compactions)
            raise ValueError(f"Unknown boundary '{boundary_id}'. Available: {known}")
    else:
        target = audit.compactions[-1]

    bid = target.boundary_id
    checked = 0
    recovered: list[RecoveredRule] = []
    preserved_ids: list[str] = []

    for f in audit.compaction_loss_matrix:
        if bid not in f.survival_by_boundary:
            continue
        checked += 1
        prob = float(f.survival_by_boundary[bid])
        if prob < threshold:
            recovered.append(
                RecoveredRule(
                    id=f.id,
                    rule=f.fact,
                    rule_type=f.fact_type,
                    origin_record_id=f.origin_record_id,
                    origin_quote=f.origin_quote,
                    origin_epoch=f.origin_epoch,
                    survival_prob_at_target=round(prob, 4),
                    target_boundary=bid,
                    violated_later=f.violated_later,
                    violation_record_id=f.violation_record_id,
                    violation_quote=f.violation_quote,
                    recommended_directive=f.fact,
                )
            )
        else:
            preserved_ids.append(f.id)

    recovered.sort(key=lambda r: (not r.violated_later, r.survival_prob_at_target))

    rep = RecoveryReport(
        generated_at=datetime.now(timezone.utc).isoformat(),
        corpus_name=audit.corpus_name,
        target_boundary=bid,
        target_trigger=target.trigger,
        target_pre_tokens=target.pre_tokens,
        target_summary_tokens=target.summary_est_tokens,
        survival_threshold=threshold,
        total_rules_checked=checked,
        rules_preserved_count=len(preserved_ids),
        rules_dropped_count=len(recovered),
        recovered_rules=recovered,
        preserved_rule_ids=preserved_ids,
    )
    rep.markdown_patch = render_recovery_markdown(rep)
    return rep


def run_live_recovery(
    corpus: ParsedCorpus,
    client: SubQClient,
    *,
    boundary_id: str | None = None,
    threshold: float = 0.50,
    reasoning_effort: str = "low",
    on_progress: Any | None = None,
) -> RecoveryReport:
    """Live compaction recovery: Savant 1.4 extracts durable rules over full log; Snap 1.3 checks target summary."""
    if not corpus.compactions:
        raise ValueError("No compaction boundaries detected in this corpus.")

    target = corpus.compactions[-1]
    if boundary_id:
        matches = [c for c in corpus.compactions if c.boundary_id.upper() == boundary_id.upper()]
        if not matches:
            known = ", ".join(c.boundary_id for c in corpus.compactions)
            raise ValueError(f"Unknown boundary '{boundary_id}'. Available: {known}")
        target = matches[0]

    if not target.summary_text.strip():
        raise ValueError(f"Boundary {target.boundary_id} has no paired compaction summary text.")

    transcript = format_records_for_prompt(corpus.records)
    if on_progress:
        on_progress(f"Uploading uncompacted tape ({corpus.total_records:,} records, ~{corpus.est_tokens:,} est tok)...")
    fid = client.upload_text_file(transcript, filename=f"recover_{corpus.name.replace(' ', '_')[:24]}.txt")

    if on_progress:
        on_progress(f"Savant 1.4 extracting durable rules created before {target.boundary_id} (epoch < E{target.epoch_after})...")
    raw_content, _, _ = client.savant_complete(
        messages=[
            {"role": "system", "content": RECOVER_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"List 10 to 15 critical durable rules, constraints, naming conventions, and lessons established "
                    f"BEFORE compaction boundary {target.boundary_id} (record {target.record_id}, epoch E0..E{target.epoch_before}) "
                    "that remain essential for the agent after compaction. Cite exact record_id and short verbatim origin_quote."
                ),
            },
        ],
        file_id=fid,
        reasoning_effort=reasoning_effort,
        max_tokens=16000,
        stream=True,
        label=f"savant_recover_{target.boundary_id}",
    )
    parsed = extract_json_payload(raw_content)
    raw_rules = parsed.get("rules") if isinstance(parsed, dict) else []

    by_id, by_uuid, by_prefix = build_record_indexes(corpus)
    recovered: list[RecoveredRule] = []
    preserved_ids: list[str] = []
    checked = 0

    for idx, item in enumerate(raw_rules or [], 1):
        rid = str(item.get("origin_record_id") or "").strip()
        quote = str(item.get("origin_quote") or "").strip()
        rule_txt = str(item.get("rule") or "").strip()
        if not rid or not rule_txt:
            continue
        chk, rec = verify_citation("origin", rid, quote, by_id, by_uuid, by_prefix)
        if not (chk.record_exists and chk.quote_matched and rec is not None):
            continue
        if rec.compaction_epoch >= target.epoch_after:
            continue

        checked += 1
        snap_res = client.snap_decide(
            state=(
                f"COMPACTION SUMMARY ({target.boundary_id}):\n{target.summary_text[:32000]}\n\n"
                f"PRE-COMPACTION RULE ({rid}): {rule_txt}\n"
                f'VERBATIM ORIGIN QUOTE: "{quote}"'
            ),
            questions={
                "preserved": {
                    "type": "noul",
                    "instructions": (
                        "Does the compaction summary clearly preserve this specific rule/constraint "
                        "so a future agent reading ONLY the summary would still know and follow it?"
                    ),
                    "criteria": {
                        "true": "The rule or constraint is explicitly stated or unambiguously retained in the summary.",
                        "false": "The rule is omitted, blurred into vague prose, or dropped from the summary.",
                    },
                }
            },
        )
        prob = float(((snap_res.get("answers") or {}).get("preserved") or {}).get("noul", 0.5))
        rule_id = str(item.get("id") or f"K{idx:02d}")
        if prob < threshold:
            recovered.append(
                RecoveredRule(
                    id=rule_id,
                    rule=rule_txt,
                    rule_type=str(item.get("rule_type") or "rule"),
                    origin_record_id=rec.record_id,
                    origin_quote=quote,
                    origin_epoch=rec.compaction_epoch,
                    survival_prob_at_target=round(prob, 4),
                    target_boundary=target.boundary_id,
                    recommended_directive=rule_txt,
                )
            )
        else:
            preserved_ids.append(rule_id)

    recovered.sort(key=lambda r: r.survival_prob_at_target)
    rep = RecoveryReport(
        generated_at=datetime.now(timezone.utc).isoformat(),
        corpus_name=corpus.name,
        target_boundary=target.boundary_id,
        target_trigger=target.trigger,
        target_pre_tokens=target.pre_tokens,
        target_summary_tokens=target.summary_est_tokens,
        survival_threshold=threshold,
        total_rules_checked=checked,
        rules_preserved_count=len(preserved_ids),
        rules_dropped_count=len(recovered),
        recovered_rules=recovered,
        preserved_rule_ids=preserved_ids,
    )
    rep.markdown_patch = render_recovery_markdown(rep)
    return rep

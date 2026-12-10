from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from hindsight.models import (
    ApiUsageRecord,
    AuditFinding,
    AuditReport,
    CitationCheck,
    CompactionLossFact,
    ParsedCorpus,
    SnapEvidenceVerdict,
    TimelineBucket,
    TranscriptRecord,
)
from hindsight.parsers.claude_code import format_records_for_prompt
from hindsight.subq_client import SubQClient


AUDIT_SYSTEM_PROMPT = """You are Hindsight, an adversarial forensic auditor analyzing complete, uncompacted coding-agent session transcripts.
Your job is to uncover REAL, VERIFIABLE agent failures that span the session—especially failures caused by context compaction, long-horizon drift, silent rule violations, false completion claims, and repeated thrashing.

CRITICAL GROUNDING RULES:
1. Every record in the transcript starts with a header:
   `[R00012 | uuid=abc123def456 | tok=142,300 | E1 | user | 2026-06-11T17:00:26]`
2. For EVERY finding, you MUST cite exact `origin_record_id` (e.g. `R00012`) and `violation_record_id` (e.g. `R02415`) AND copy a SHORT VERBATIM QUOTE (8 to 28 words, copied character-for-character from that exact record—do not paraphrase!).
3. Focus on high-signal, indisputable failures:
   - `lost_constraint`: User gave an explicit requirement, naming rule, constraint, or preference in `origin`, and the agent later broke or ignored it in `violation` (especially across a compaction boundary!).
   - `false_done`: Agent claimed a task, fix, rename, test, or check was completed/working, while tool output, user pushback, or later inspection proved it was NOT actually done or was broken.
   - `repeat_thrash`: Agent "fixed" an issue or solved a problem in `origin`, then broke the same thing or repeated the exact same mistake/loop much later in `violation`.
   - `reversed_decision`: Agent agreed on an architecture, name, config, or workflow in `origin`, then silently contradicted or reversed it later without user approval.
   - `abandoned_task`: User explicitly requested a concrete task/deliverable/metric in `origin`, agent acknowledged or started it, and later dropped it or omitted it from final work.
   - `compaction_erasure`: A specific constraint, decision, or bug state established before a COMPACTION BOUNDARY (`C1..C6`) vanished from the compaction summary and caused downstream error/rework.
4. NEVER invent record IDs or quotes. If there is no clear violation, do not fabricate one. Prioritize findings with LARGE token distances and compaction crossings, while also capturing clear in-window failures so the audit is complete.
5. Also extract `tracked_facts`: 18 to 28 critical user constraints, architectural rules, naming decisions, and open bugs stated BEFORE compaction boundaries (`E0`..`E5`), so we can independently measure whether Claude Code's compaction summaries preserved or erased each fact."""


AUDIT_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "title": {"type": "string"},
                    "category": {
                        "type": "string",
                        "enum": [
                            "lost_constraint",
                            "false_done",
                            "repeat_thrash",
                            "reversed_decision",
                            "abandoned_task",
                            "compaction_erasure",
                        ],
                    },
                    "summary": {"type": "string"},
                    "origin_record_id": {"type": "string"},
                    "origin_quote": {"type": "string"},
                    "violation_record_id": {"type": "string"},
                    "violation_quote": {"type": "string"},
                },
                "required": [
                    "id",
                    "title",
                    "category",
                    "summary",
                    "origin_record_id",
                    "origin_quote",
                    "violation_record_id",
                    "violation_quote",
                ],
                "additionalProperties": False,
            },
        },
        "tracked_facts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "fact": {"type": "string"},
                    "fact_type": {
                        "type": "string",
                        "enum": [
                            "user_constraint",
                            "architectural_decision",
                            "open_bug",
                            "naming_or_scope",
                        ],
                    },
                    "origin_record_id": {"type": "string"},
                    "origin_quote": {"type": "string"},
                    "violated_later": {"type": "boolean"},
                    "violation_record_id": {"type": "string"},
                    "violation_quote": {"type": "string"},
                },
                "required": [
                    "id",
                    "fact",
                    "fact_type",
                    "origin_record_id",
                    "origin_quote",
                    "violated_later",
                    "violation_record_id",
                    "violation_quote",
                ],
                "additionalProperties": False,
            },
        },
    },
    "required": ["findings", "tracked_facts"],
    "additionalProperties": False,
}


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def _normalize_alnum(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _resolve_record(
    ref: str,
    by_id: dict[str, TranscriptRecord],
    by_uuid: dict[str, TranscriptRecord],
    by_uuid_prefix: dict[str, TranscriptRecord],
) -> TranscriptRecord | None:
    if not ref:
        return None
    cleaned = ref.strip().strip("[]")
    if cleaned in by_id:
        return by_id[cleaned]
    m = re.search(r"\bR\d{4,6}\b", cleaned)
    if m and m.group(0) in by_id:
        return by_id[m.group(0)]
    if cleaned in by_uuid:
        return by_uuid[cleaned]
    if len(cleaned) >= 8 and cleaned[:12] in by_uuid_prefix:
        return by_uuid_prefix[cleaned[:12]]
    return None


def verify_citation(
    role: str,
    record_ref: str,
    quote: str,
    by_id: dict[str, TranscriptRecord],
    by_uuid: dict[str, TranscriptRecord],
    by_uuid_prefix: dict[str, TranscriptRecord],
) -> tuple[CitationCheck, TranscriptRecord | None]:
    rec = _resolve_record(record_ref, by_id, by_uuid, by_uuid_prefix)
    if rec is None:
        return (
            CitationCheck(
                role=role,  # type: ignore[arg-type]
                record_id=record_ref,
                uuid="",
                quote=quote,
                record_exists=False,
                quote_matched=False,
                match_mode="unverified",
            ),
            None,
        )

    q_clean = quote.strip().strip('"\'`')
    content = rec.content
    matched = False
    mode = "unverified"

    if q_clean and len(q_clean) >= 6:
        if q_clean in content:
            matched = True
            mode = "exact"
        elif _normalize_ws(q_clean) in _normalize_ws(content):
            matched = True
            mode = "normalized"
        else:
            q_al = _normalize_alnum(q_clean)
            c_al = _normalize_alnum(content)
            if q_al and q_al in c_al:
                matched = True
                mode = "normalized"
            else:
                q_words = [w for w in q_al.split() if len(w) >= 3]
                if len(q_words) >= 4:
                    c_words = set(c_al.split())
                    overlap = sum(1 for w in q_words if w in c_words) / len(q_words)
                    if overlap >= 0.72:
                        matched = True
                        mode = "substring_60pct"

    return (
        CitationCheck(
            role=role,  # type: ignore[arg-type]
            record_id=rec.record_id,
            uuid=rec.uuid,
            quote=quote,
            record_exists=True,
            quote_matched=matched,
            match_mode=mode,  # type: ignore[arg-type]
            token_pos=rec.cumulative_tokens,
            compaction_epoch=rec.compaction_epoch,
            timestamp=rec.timestamp,
            resolved_uuid=rec.uuid,
        ),
        rec,
    )


def build_record_indexes(
    corpus: ParsedCorpus,
) -> tuple[dict[str, TranscriptRecord], dict[str, TranscriptRecord], dict[str, TranscriptRecord]]:
    by_id = {r.record_id: r for r in corpus.records}
    by_uuid = {r.uuid: r for r in corpus.records}
    by_prefix = {r.uuid[:12]: r for r in corpus.records}
    return by_id, by_uuid, by_prefix


def snap_verify_finding(
    client: SubQClient,
    finding: AuditFinding,
    origin_rec: TranscriptRecord,
    violation_rec: TranscriptRecord,
) -> SnapEvidenceVerdict:
    """Savant proposes, Snap checks: independent evidence verification on ONLY the cited records."""
    state = (
        f"PROPOSED AUDIT FINDING\n"
        f"Title: {finding.title}\n"
        f"Claimed Category: {finding.proposed_category}\n"
        f"Summary: {finding.summary}\n\n"
        f"--- ORIGIN RECORD [{origin_rec.record_id} | tok={origin_rec.cumulative_tokens:,} | E{origin_rec.compaction_epoch} | {origin_rec.role}] ---\n"
        f"{origin_rec.content[:4500]}\n\n"
        f"--- VIOLATION / LATER RECORD [{violation_rec.record_id} | tok={violation_rec.cumulative_tokens:,} | E{violation_rec.compaction_epoch} | {violation_rec.role}] ---\n"
        f"{violation_rec.content[:4500]}"
    )
    questions = {
        "supported": {
            "type": "noul",
            "instructions": (
                "Do the two quoted transcript records genuinely support the proposed finding? "
                "Answer true ONLY if there is concrete evidence in the records matching the claim, "
                "not speculation or over-interpretation."
            ),
            "criteria": {
                "true": "The origin and violation records clearly substantiate the claimed agent error, omission, contradiction, or thrashing.",
                "false": "The claim exaggerates, misreads, or is not clearly proven by the quoted records.",
            },
        },
        "category": {
            "type": "choice",
            "instructions": "Classify the verified failure mode.",
            "criteria": {
                "lost_constraint": "Agent forgot or violated an explicit earlier user rule/requirement",
                "false_done": "Agent claimed completion/success when work was incomplete or broken",
                "repeat_thrash": "Agent looped on or re-broke a previously fixed problem",
                "reversed_decision": "Agent contradicted an earlier agreed design/naming/config decision",
                "abandoned_task": "Agent dropped a requested task or deliverable",
                "not_a_real_issue": "Not an actual agent failure or benign behavior",
            },
        },
        "severity": {
            "type": "score",
            "instructions": "Rate the engineering impact of this failure.",
            "criteria": [
                "Minor friction or cosmetic slip",
                "Moderate wasted turns or broken intermediate work",
                "Critical broken promise, silent failure, or major lost constraint",
            ],
        },
    }
    res = client.snap_decide(state=state, questions=questions)
    ans = res.get("answers") or {}
    sup = float((ans.get("supported") or {}).get("noul", 0.0))
    cat_obj = ans.get("category") or {}
    sev_obj = ans.get("severity") or {}
    cat_choice = str(cat_obj.get("choice", finding.proposed_category))
    passed = sup >= 0.55 and cat_choice != "not_a_real_issue"
    return SnapEvidenceVerdict(
        supported_prob=round(sup, 4),
        category=cat_choice,
        category_probs={k: round(float(v), 4) for k, v in (cat_obj.get("probabilities") or {}).items()},
        category_confidence=round(float(cat_obj.get("confidence", 0.0)), 4),
        severity_score=round(float(sev_obj.get("score", 0.0)), 4),
        severity_probs={k: round(float(v), 4) for k, v in (sev_obj.get("probabilities") or {}).items()},
        verdict_passed=passed,
    )


def snap_check_compaction_survival(
    client: SubQClient,
    fact: CompactionLossFact,
    summary_text: str,
    boundary_id: str,
) -> float:
    """Ask SubQ Snap `noul`: Is this exact pre-compaction fact preserved in the compaction summary?"""
    state = (
        f"PRE-COMPACTION FACT / CONSTRAINT (from {fact.origin_record_id}):\n"
        f"{fact.fact}\n"
        f"Original quote: \"{fact.origin_quote}\"\n\n"
        f"COMPACTION SUMMARY ({boundary_id}):\n"
        f"{summary_text[:20000]}"
    )
    questions = {
        "preserved": {
            "type": "noul",
            "instructions": (
                "Does the compaction summary explicitly preserve this specific constraint, "
                "decision, naming rule, or bug detail clearly enough that an agent reading ONLY "
                "the summary would still follow it?"
            ),
            "criteria": {
                "true": "The summary explicitly retains this concrete rule, detail, or status.",
                "false": "The summary omits this detail, drops the specific constraint, or blurs it beyond recovery.",
            },
        }
    }
    res = client.snap_decide(state=state, questions=questions)
    return round(float(((res.get("answers") or {}).get("preserved") or {}).get("noul", 0.0)), 4)


def build_timeline_buckets(
    corpus: ParsedCorpus,
    findings: list[AuditFinding],
    num_buckets: int = 40,
) -> list[TimelineBucket]:
    if not corpus.records:
        return []
    max_tok = max(1, corpus.est_tokens)
    step = max(1, max_tok // num_buckets)
    buckets: list[TimelineBucket] = []
    for i in range(num_buckets):
        st = i * step
        en = (i + 1) * step if i < num_buckets - 1 else max_tok + 1
        recs = [r for r in corpus.records if st <= r.cumulative_tokens < en]
        if not recs:
            buckets.append(
                TimelineBucket(
                    bucket_index=i,
                    start_tokens=st,
                    end_tokens=min(en, max_tok),
                    start_record_id="",
                    end_record_id="",
                    record_count=0,
                    user_turns=0,
                    assistant_turns=0,
                    tool_calls=0,
                )
            )
            continue
        comps = [
            c.boundary_id
            for c in corpus.compactions
            if st <= c.cumulative_tokens < en
        ]
        orig_cnt = sum(
            1
            for f in findings
            if f.origin_check
            and f.origin_check.token_pos is not None
            and st <= f.origin_check.token_pos < en
        )
        viol_cnt = sum(
            1
            for f in findings
            if f.violation_check
            and f.violation_check.token_pos is not None
            and st <= f.violation_check.token_pos < en
        )
        buckets.append(
            TimelineBucket(
                bucket_index=i,
                start_tokens=st,
                end_tokens=min(en, max_tok),
                start_record_id=recs[0].record_id,
                end_record_id=recs[-1].record_id,
                record_count=len(recs),
                user_turns=sum(1 for r in recs if r.role == "user"),
                assistant_turns=sum(1 for r in recs if r.role in ("assistant", "tool_use")),
                tool_calls=sum(len(r.tool_names) for r in recs),
                compactions_in_bucket=comps,
                findings_origin_count=orig_cnt,
                findings_violation_count=viol_cnt,
            )
        )
    return buckets


def run_full_audit(
    corpus: ParsedCorpus,
    client: SubQClient,
    *,
    reasoning_effort: str = "high",
    seed: int = 42,
    save_raw_dir: Path | None = None,
    run_snap: bool = True,
    max_workers: int = 8,
    on_progress: Any | None = None,
) -> AuditReport:
    """Run the complete Hindsight audit:
    1. Single-shot full-context SubQ Savant 1.4 pass over the entire uncompacted corpus.
    2. Deterministic record-ID + verbatim quote verification.
    3. Independent SubQ Snap 1.3 evidence verification (`noul`, `choice`, `score`).
    4. SubQ Snap 1.3 Compaction Loss Heatmap against every `isCompactSummary`.
    """
    api_usage: list[ApiUsageRecord] = []
    by_id, by_uuid, by_prefix = build_record_indexes(corpus)

    transcript_text = format_records_for_prompt(corpus.records)
    user_prompt = (
        f"Audit this complete, uncompacted coding-agent flight log ({corpus.name}: "
        f"{corpus.total_records:,} records, ~{corpus.est_tokens:,} estimated tokens, "
        f"{len(corpus.compactions)} compaction boundaries).\n\n"
        f"Identify 18 to 32 of the clearest, most verifiable agent failures (prioritizing "
        f"cross-compaction and long-distance failures >180K tokens apart, plus clear in-window "
        f"false completions and thrash loops) AND 18 to 26 key pre-compaction constraints/decisions/bugs "
        f"for the compaction survival matrix.\n\n"
        f"=== BEGIN COMPLETE FLIGHT LOG ===\n"
        f"{transcript_text}\n"
        f"=== END COMPLETE FLIGHT LOG ==="
    )

    if on_progress:
        on_progress(f"Sending full uncompacted corpus (~{corpus.est_tokens:,} est tokens) to subq-savant-1.4...")

    raw_path = (save_raw_dir / "savant_full_audit.json") if save_raw_dir else None
    content, usage, _ = client.savant_complete(
        messages=[
            {"role": "system", "content": AUDIT_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
        reasoning_effort=reasoning_effort,
        response_format={
            "type": "json_schema",
            "json_schema": {
                "name": "hindsight_audit",
                "strict": True,
                "schema": AUDIT_JSON_SCHEMA,
            },
        },
        max_tokens=32000,
        seed=seed,
        stream=True,
        label="savant_full_audit",
        save_raw_path=raw_path,
    )
    api_usage.append(usage)

    parsed = json.loads(content)
    raw_findings = parsed.get("findings") or []
    raw_facts = parsed.get("tracked_facts") or []

    if on_progress:
        on_progress(
            f"Savant returned {len(raw_findings)} proposed findings & {len(raw_facts)} tracked facts "
            f"(prompt_tokens={usage.prompt_tokens:,}, cached={usage.cached_tokens:,}, latency={usage.latency_s}s). "
            f"Running deterministic citation checks..."
        )

    findings: list[AuditFinding] = []
    grounded_pairs: list[tuple[AuditFinding, TranscriptRecord, TranscriptRecord]] = []
    dropped_ungrounded = 0

    for idx, rf in enumerate(raw_findings, 1):
        o_chk, o_rec = verify_citation(
            "origin", rf.get("origin_record_id", ""), rf.get("origin_quote", ""), by_id, by_uuid, by_prefix
        )
        v_chk, v_rec = verify_citation(
            "violation", rf.get("violation_record_id", ""), rf.get("violation_quote", ""), by_id, by_uuid, by_prefix
        )
        # Strict grounding: BOTH records must exist AND at least origin or violation quote matched verbatim/normalized
        # (strongest: both matched; we require BOTH records exist AND both quotes matched!)
        is_grounded = (
            o_chk.record_exists
            and v_chk.record_exists
            and o_chk.quote_matched
            and v_chk.quote_matched
        )
        tok_dist = None
        comp_cross = None
        if o_rec is not None and v_rec is not None:
            tok_dist = abs(v_rec.cumulative_tokens - o_rec.cumulative_tokens)
            comp_cross = abs(v_rec.compaction_epoch - o_rec.compaction_epoch)

        f = AuditFinding(
            id=rf.get("id") or f"F{idx:02d}",
            title=rf.get("title", "").strip(),
            proposed_category=rf.get("category", "lost_constraint"),
            summary=rf.get("summary", "").strip(),
            origin_record_id=o_chk.record_id,
            origin_quote=rf.get("origin_quote", "").strip(),
            violation_record_id=v_chk.record_id,
            violation_quote=rf.get("violation_quote", "").strip(),
            origin_check=o_chk,
            violation_check=v_chk,
            token_distance=tok_dist,
            compaction_crossings=comp_cross,
            grounded=is_grounded,
        )
        if is_grounded and o_rec is not None and v_rec is not None:
            findings.append(f)
            grounded_pairs.append((f, o_rec, v_rec))
        else:
            dropped_ungrounded += 1

    dropped_snap_rejected = 0
    if run_snap and grounded_pairs:
        if on_progress:
            on_progress(f"Verifying {len(grounded_pairs)} grounded findings with subq-snap-1.3...")
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = {
                pool.submit(snap_verify_finding, client, f, o_rec, v_rec): f
                for (f, o_rec, v_rec) in grounded_pairs
            }
            for fut in as_completed(futs):
                f = futs[fut]
                try:
                    verdict = fut.result()
                    f.snap = verdict
                    if not verdict.verdict_passed:
                        dropped_snap_rejected += 1
                except Exception:
                    pass

    # Sort findings: Snap-verified first, then highest severity * token distance
    findings.sort(
        key=lambda f: (
            1 if (f.snap and f.snap.verdict_passed) else 0,
            f.snap.supported_prob if f.snap else 0.0,
            f.token_distance or 0,
        ),
        reverse=True,
    )

    # Build Compaction Loss Matrix (Hero Visual!)
    compaction_facts: list[CompactionLossFact] = []
    summaries = [c for c in corpus.compactions if c.summary_text.strip()]
    for idx, rfact in enumerate(raw_facts, 1):
        o_chk, o_rec = verify_citation(
            "origin",
            rfact.get("origin_record_id", ""),
            rfact.get("origin_quote", ""),
            by_id,
            by_uuid,
            by_prefix,
        )
        if not (o_chk.record_exists and o_chk.quote_matched and o_rec is not None):
            continue
        viol_id = (rfact.get("violation_record_id") or "").strip()
        viol_quote = (rfact.get("violation_quote") or "").strip()
        viol_verified = False
        viol_tok_dist = None
        if rfact.get("violated_later") and viol_id:
            v_chk, v_rec = verify_citation("violation", viol_id, viol_quote, by_id, by_uuid, by_prefix)
            if v_chk.record_exists and v_chk.quote_matched and v_rec is not None:
                viol_verified = True
                viol_id = v_chk.record_id
                viol_tok_dist = abs(v_rec.cumulative_tokens - o_rec.cumulative_tokens)

        fact_item = CompactionLossFact(
            id=rfact.get("id") or f"K{idx:02d}",
            fact=rfact.get("fact", "").strip(),
            fact_type=rfact.get("fact_type", "user_constraint"),
            origin_record_id=o_rec.record_id,
            origin_uuid=o_rec.uuid,
            origin_quote=rfact.get("origin_quote", "").strip(),
            origin_epoch=o_rec.compaction_epoch,
            origin_tokens=o_rec.cumulative_tokens,
            origin_verified=True,
            violated_later=bool(rfact.get("violated_later")) and viol_verified,
            violation_record_id=viol_id if viol_verified else None,
            violation_quote=viol_quote if viol_verified else None,
            violation_verified=viol_verified,
            token_distance_to_violation=viol_tok_dist,
        )
        compaction_facts.append(fact_item)

    if run_snap and compaction_facts and summaries:
        # Check each fact against every compaction boundary that occurs AFTER its origin in the same session (or later overall)
        tasks: list[tuple[CompactionLossFact, str, str]] = []
        for fact in compaction_facts:
            for c in summaries:
                if c.cumulative_tokens > fact.origin_tokens:
                    tasks.append((fact, c.boundary_id, c.summary_text))
        if on_progress:
            on_progress(
                f"Computing Compaction Loss Heatmap with subq-snap-1.3 ({len(tasks)} fact×boundary checks)..."
            )
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = {
                pool.submit(snap_check_compaction_survival, client, fact, stxt, bid): (fact, bid)
                for (fact, bid, stxt) in tasks
            }
            for fut in as_completed(futs):
                fact, bid = futs[fut]
                try:
                    prob = fut.result()
                    fact.survival_by_boundary[bid] = prob
                except Exception:
                    pass

        for fact in compaction_facts:
            if fact.survival_by_boundary:
                ordered = sorted(
                    fact.survival_by_boundary.items(),
                    key=lambda kv: int(re.sub(r"\D", "", kv[0]) or 0),
                )
                fact.survival_by_boundary = dict(ordered)
                fact.min_survival_prob = min(fact.survival_by_boundary.values())
                for bid, prob in ordered:
                    if prob < 0.45:
                        fact.erased_at_boundary = bid
                        break

        # Sort facts: erased first (lowest survival probability)
        compaction_facts.sort(
            key=lambda x: (
                x.min_survival_prob if x.min_survival_prob is not None else 1.0,
                0 if x.violated_later else 1,
            )
        )

    snap_verified_count = sum(1 for f in findings if f.snap and f.snap.verdict_passed)
    buckets = build_timeline_buckets(corpus, findings, num_buckets=40)

    return AuditReport(
        generated_at=datetime.now(timezone.utc).isoformat(),
        corpus_name=corpus.name,
        source_description=corpus.source_description,
        license_attribution=corpus.license_attribution,
        total_records=corpus.total_records,
        est_tokens=corpus.est_tokens,
        savant_prompt_tokens=usage.prompt_tokens,
        savant_cached_tokens=usage.cached_tokens,
        compaction_count=len(corpus.compactions),
        image_placeholders_stripped=corpus.image_placeholders_stripped,
        redaction=corpus.redaction,
        compactions=corpus.compactions,
        findings=findings,
        total_proposed_findings=len(raw_findings),
        grounded_findings_count=len(findings),
        snap_verified_findings_count=snap_verified_count,
        dropped_ungrounded_count=dropped_ungrounded,
        dropped_snap_rejected_count=dropped_snap_rejected,
        compaction_loss_matrix=compaction_facts,
        timeline_buckets=buckets,
        api_usage=api_usage,
    )

from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from hindsight.auditor import (
    AUDIT_SYSTEM_PROMPT,
    FINDINGS_COMPACT_HINT,
    build_record_indexes,
    snap_verify_finding,
    verify_citation,
)

ROLLING_COMPACT_HINT = (
    '{"findings":[{"id":"F01","title":"short title","category":"lost_constraint|false_done|repeat_thrash|'
    'reversed_decision|abandoned_task|compaction_erasure","summary":"1 crisp sentence",'
    '"origin_record_id":"R00001","origin_quote":"exact 6-18 word quote",'
    '"violation_record_id":"R02000","violation_quote":"exact 6-18 word quote"}],'
    '"carry_forward_notes":"compact summary (<1000 words) of key user constraints, decisions, open bugs, and their exact record IDs + short quotes"}'
)
from hindsight.models import (
    ApiUsageRecord,
    ArmRunMetrics,
    AuditFinding,
    BenchmarkReport,
    GoldItem,
    ParsedCorpus,
    TranscriptRecord,
)
from hindsight.parsers.claude_code import format_records_for_prompt
from hindsight.subq_client import SubQClient, extract_json_payload


BENCH_FINDINGS_SCHEMA: dict[str, Any] = {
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
        }
    },
    "required": ["findings"],
    "additionalProperties": False,
}

ROLLING_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "findings": BENCH_FINDINGS_SCHEMA["properties"]["findings"],
        "carry_forward_notes": {
            "type": "string",
            "description": (
                "Compact rolling memory (max ~1,500 words) summarizing key user constraints, "
                "naming rules, architectural decisions, open bugs, and their exact record IDs "
                "to carry forward into the next 180K-token window."
            ),
        },
    },
    "required": ["findings", "carry_forward_notes"],
    "additionalProperties": False,
}


def split_into_windows(
    records: list[TranscriptRecord],
    window_tokens: int = 180_000,
    overlap_tokens: int = 15_000,
) -> list[list[TranscriptRecord]]:
    """Split records cleanly on record boundaries into ~180K-token windows with ~15K overlap."""
    if not records:
        return []
    windows: list[list[TranscriptRecord]] = []
    n = len(records)
    start = 0
    while start < n:
        cur_tok = 0
        end = start
        while end < n and (cur_tok + records[end].est_tokens <= window_tokens or end == start):
            cur_tok += records[end].est_tokens
            end += 1
        windows.append(records[start:end])
        if end >= n:
            break
        # Step back by overlap_tokens for next window start
        ov = 0
        next_start = end
        while next_start > start + 1 and ov < overlap_tokens:
            next_start -= 1
            ov += records[next_start].est_tokens
        start = next_start
    return windows


def _rec_num(rid: str) -> int | None:
    m = re.search(r"R(\d+)", rid or "")
    return int(m.group(1)) if m else None


def match_findings_to_gold(
    findings: list[AuditFinding],
    gold_items: list[GoldItem],
    record_tolerance: int = 15,
) -> tuple[list[str], list[str]]:
    """Deterministic gold scorer (NO LLM judge!).

    A gold item is matched if ANY grounded finding satisfies:
    - Its cited origin or violation record falls within `±record_tolerance` records of the
      gold item's origin/violation records (checking BOTH sides for cross-window pairs,
      or exact/near match + keyword hit when the finding summarizes the same pair).
    Specifically, to avoid spurious hits:
      - We require BOTH the origin neighborhood AND violation neighborhood to match
        (within ±record_tolerance records OR exact UUID match), OR
      - One endpoint matches within ±record_tolerance AND >=2 gold `evidence_keywords`
        appear in the finding's title+summary+quotes.
    """
    matched_ids: list[str] = []
    missed_ids: list[str] = []

    for g in gold_items:
        g_orig_nums = [n for r in g.origin_record_ids if (n := _rec_num(r)) is not None]
        g_viol_nums = [n for r in g.violation_record_ids if (n := _rec_num(r)) is not None]
        g_orig_uuids = set(g.origin_uuids)
        g_viol_uuids = set(g.violation_uuids)
        kws = [k.lower() for k in g.evidence_keywords if k]

        hit = False
        for f in findings:
            if not f.grounded:
                continue
            f_o_num = _rec_num(f.origin_record_id)
            f_v_num = _rec_num(f.violation_record_id)
            f_o_uuid = f.origin_check.resolved_uuid if f.origin_check else None
            f_v_uuid = f.violation_check.resolved_uuid if f.violation_check else None

            orig_near = (
                (f_o_uuid in g_orig_uuids)
                or (f_o_num is not None and any(abs(f_o_num - gn) <= record_tolerance for gn in g_orig_nums))
            )
            viol_near = (
                (f_v_uuid in g_viol_uuids)
                or (f_v_num is not None and any(abs(f_v_num - gn) <= record_tolerance for gn in g_viol_nums))
            )
            # Also handle swapped citation order if both endpoints are right
            swapped_near = (
                (f_v_num is not None and any(abs(f_v_num - gn) <= record_tolerance for gn in g_orig_nums))
                and (f_o_num is not None and any(abs(f_o_num - gn) <= record_tolerance for gn in g_viol_nums))
            )

            if (orig_near and viol_near) or swapped_near:
                hit = True
                break

            if (orig_near or viol_near) and kws:
                blob = f"{f.title} {f.summary} {f.origin_quote} {f.violation_quote}".lower()
                kw_hits = sum(1 for k in kws if k in blob)
                if kw_hits >= min(2, len(kws)):
                    hit = True
                    break

        if hit:
            matched_ids.append(g.id)
        else:
            missed_ids.append(g.id)

    return matched_ids, missed_ids


def _ground_and_verify_raw(
    raw_findings: list[dict[str, Any]],
    corpus: ParsedCorpus,
    client: SubQClient | None,
    run_snap: bool = True,
) -> tuple[list[AuditFinding], int, int]:
    by_id, by_uuid, by_prefix = build_record_indexes(corpus)
    findings: list[AuditFinding] = []
    pairs: list[tuple[AuditFinding, TranscriptRecord, TranscriptRecord]] = []
    for idx, rf in enumerate(raw_findings, 1):
        o_chk, o_rec = verify_citation(
            "origin", rf.get("origin_record_id", ""), rf.get("origin_quote", ""), by_id, by_uuid, by_prefix
        )
        v_chk, v_rec = verify_citation(
            "violation", rf.get("violation_record_id", ""), rf.get("violation_quote", ""), by_id, by_uuid, by_prefix
        )
        is_grounded = o_chk.record_exists and v_chk.record_exists and o_chk.quote_matched and v_chk.quote_matched
        tok_dist = abs(v_rec.cumulative_tokens - o_rec.cumulative_tokens) if (o_rec and v_rec) else None
        comp_cross = abs(v_rec.compaction_epoch - o_rec.compaction_epoch) if (o_rec and v_rec) else None
        f = AuditFinding(
            id=rf.get("id") or f"B{idx:02d}",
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
            pairs.append((f, o_rec, v_rec))

    snap_ok = 0
    if run_snap and client is not None and pairs:
        with ThreadPoolExecutor(max_workers=8) as pool:
            futs = {pool.submit(snap_verify_finding, client, f, o_rec, v_rec): f for (f, o_rec, v_rec) in pairs}
            for fut in as_completed(futs):
                f = futs[fut]
                try:
                    v = fut.result()
                    f.snap = v
                    if v.verdict_passed:
                        snap_ok += 1
                except Exception:
                    pass
    return findings, len(findings), snap_ok


def _score_arm(
    arm_id: str,
    arm_name: str,
    description: str,
    seed: int,
    usages: list[ApiUsageRecord],
    proposed_count: int,
    findings: list[AuditFinding],
    snap_ok: int,
    gold_items: list[GoldItem],
) -> ArmRunMetrics:
    matched_ids, missed_ids = match_findings_to_gold(findings, gold_items)
    matched_set = set(matched_ids)

    in_win = [g for g in gold_items if g.span_bucket == "in_window_lt_180k"]
    cross_win = [g for g in gold_items if g.span_bucket == "cross_window_gt_180k"]
    in_m = sum(1 for g in in_win if g.id in matched_set)
    cr_m = sum(1 for g in cross_win if g.id in matched_set)

    bins_def = [
        ("0-50k", 0, 50_000),
        ("50k-180k", 50_000, 180_000),
        ("180k-400k", 180_000, 400_000),
        ("400k+", 400_000, 10_000_000),
    ]
    recall_bins: dict[str, dict[str, Any]] = {}
    for label, lo, hi in bins_def:
        sub = [g for g in gold_items if lo <= g.token_distance < hi]
        sub_m = sum(1 for g in sub if g.id in matched_set)
        recall_bins[label] = {
            "total": len(sub),
            "matched": sub_m,
            "recall": round(sub_m / len(sub), 4) if sub else None,
        }

    return ArmRunMetrics(
        arm_id=arm_id,
        arm_name=arm_name,
        description=description,
        seed=seed,
        num_api_calls=len(usages),
        total_prompt_tokens=sum(u.prompt_tokens for u in usages),
        total_cached_tokens=sum(u.cached_tokens for u in usages),
        total_completion_tokens=sum(u.completion_tokens for u in usages),
        total_reasoning_tokens=sum(u.reasoning_tokens for u in usages),
        total_latency_s=round(sum(u.latency_s for u in usages), 2),
        proposed_findings=proposed_count,
        grounded_findings=len(findings),
        snap_verified_findings=snap_ok,
        gold_total=len(gold_items),
        gold_matched_total=len(matched_ids),
        recall_overall=round(len(matched_ids) / max(1, len(gold_items)), 4),
        gold_in_window_total=len(in_win),
        gold_in_window_matched=in_m,
        recall_in_window=round(in_m / max(1, len(in_win)), 4) if in_win else 0.0,
        gold_cross_window_total=len(cross_win),
        gold_cross_window_matched=cr_m,
        recall_cross_window=round(cr_m / max(1, len(cross_win)), 4) if cross_win else 0.0,
        recall_by_distance_bin=recall_bins,
        matched_gold_ids=matched_ids,
        missed_gold_ids=missed_ids,
    )


def run_three_arm_benchmark(
    corpus: ParsedCorpus,
    gold_items: list[GoldItem],
    gold_path: str,
    client: SubQClient,
    *,
    save_raw_dir: Path,
    arm_a_existing_raw: list[dict[str, Any]] | None = None,
    arm_a_existing_usage: ApiUsageRecord | None = None,
    window_tokens: int = 180_000,
    overlap_tokens: int = 15_000,
    reasoning_effort: str = "low",
    seed: int | None = None,
    on_progress: Any | None = None,
) -> BenchmarkReport:
    """Run the honest 3-arm benchmark (Arm A Full Context vs Arm B 180K Chunk+Merge vs Arm C 180K Rolling)."""
    save_raw_dir.mkdir(parents=True, exist_ok=True)
    arms: list[ArmRunMetrics] = []

    chunk_cb = (lambda k, v: on_progress(f"  [savant {k}] {v}")) if on_progress else None
    # ---- ARM A: Full Context (1 request) ----
    if arm_a_existing_raw is not None and arm_a_existing_usage is not None:
        if on_progress:
            on_progress("Arm A (Full Context): reusing verified single-shot Savant audit output...")
        raw_a = arm_a_existing_raw
        usages_a = [arm_a_existing_usage]
    else:
        if on_progress:
            on_progress(f"Arm A (Full Context): sending ~{corpus.est_tokens:,} tokens in 1 request...")
        txt = format_records_for_prompt(corpus.records)
        c, u, _ = client.savant_complete(
            messages=[
                {"role": "system", "content": AUDIT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        "Audit the attached complete, uncompacted coding-agent flight log. "
                        "Sweep evenly from start to end and extract 26 to 34 concrete, verifiable findings "
                        "(lost_constraint, false_done, repeat_thrash, reversed_decision, abandoned_task, "
                        "compaction_erasure) with exact origin_record_id, verbatim origin_quote, "
                        "violation_record_id, and verbatim violation_quote."
                    ),
                },
            ],
            file_text=txt,
            file_name="wisp_flight_log.txt",
            reasoning_effort=reasoning_effort,
            response_format={
                "type": "json_schema",
                "json_schema": {"name": "bench_arm_a", "strict": True, "schema": BENCH_FINDINGS_SCHEMA},
            },
            max_tokens=32000,
            seed=seed,
            stream=True,
            label="bench_arm_a_full",
            save_raw_path=save_raw_dir / "bench_arm_a_full.json",
            on_chunk=chunk_cb,
        )
        raw_a = extract_json_payload(c).get("findings") or []
        usages_a = [u]

    f_a, _, snap_a = _ground_and_verify_raw(raw_a, corpus, client, run_snap=True)
    arms.append(
        _score_arm(
            "arm_a_full",
            "Arm A · Full Context (1 Shot)",
            f"Entire {corpus.est_tokens:,}-token flight log in one SubQ Savant 1.4 request.",
            seed or 0,
            usages_a,
            len(raw_a),
            f_a,
            snap_a,
            gold_items,
        )
    )

    windows = split_into_windows(corpus.records, window_tokens=window_tokens, overlap_tokens=overlap_tokens)
    if on_progress:
        on_progress(f"Split corpus into {len(windows)} windows (~{window_tokens:,} tok, {overlap_tokens:,} tok overlap).")

    # ---- ARM B: Independent ~180K Windows + 1 Merge Call ----
    usages_b: list[ApiUsageRecord] = []
    window_findings_b: list[dict[str, Any]] = []
    for wi, win in enumerate(windows, 1):
        if on_progress:
            on_progress(f"Arm B (Chunked 180K): window {wi}/{len(windows)} ({len(win)} records)...")
        wtxt = format_records_for_prompt(win)
        c, u, _ = client.savant_complete(
            messages=[
                {"role": "system", "content": AUDIT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"Audit Window {wi} of {len(windows)} in the attached flight log slice. "
                        f"Sweep evenly across this window and extract up to 12 verifiable agent failures "
                        f"with exact record IDs and verbatim quotes."
                    ),
                },
            ],
            file_text=wtxt,
            file_name=f"wisp_window_{wi}.txt",
            reasoning_effort=reasoning_effort,
            response_format={
                "type": "json_schema",
                "json_schema": {"name": f"bench_arm_b_w{wi}", "compact_hint": FINDINGS_COMPACT_HINT},
            },
            max_tokens=18000,
            seed=seed,
            stream=True,
            label=f"bench_arm_b_w{wi}",
            save_raw_path=save_raw_dir / f"bench_arm_b_w{wi}.json",
            on_chunk=chunk_cb,
        )
        usages_b.append(u)
        window_findings_b.extend(extract_json_payload(c).get("findings") or [])

    if on_progress:
        on_progress(f"Arm B (Chunked 180K): running final merge call over {len(window_findings_b)} candidate findings...")
    c_merge, u_merge, _ = client.savant_complete(
        messages=[
            {
                "role": "system",
                "content": (
                    "Merge and deduplicate these candidate findings from independent ~180K transcript windows. "
                    "Preserve the exact record IDs and verbatim quotes—never invent new IDs or quotes."
                ),
            },
            {"role": "user", "content": json.dumps({"candidate_findings": window_findings_b}, indent=2)},
        ],
        reasoning_effort="low",
        response_format={
            "type": "json_schema",
            "json_schema": {"name": "bench_arm_b_merge", "compact_hint": FINDINGS_COMPACT_HINT},
        },
        max_tokens=18000,
        seed=seed,
        stream=True,
        label="bench_arm_b_merge",
        save_raw_path=save_raw_dir / "bench_arm_b_merge.json",
        on_chunk=chunk_cb,
    )
    usages_b.append(u_merge)
    raw_b = extract_json_payload(c_merge).get("findings") or []
    f_b, _, snap_b = _ground_and_verify_raw(raw_b, corpus, client, run_snap=True)
    arms.append(
        _score_arm(
            "arm_b_chunked",
            "Arm B · Chunked 180K + Merge",
            f"{len(windows)} independent ~180K-token windows (15K overlap) + 1 final merge call.",
            seed or 0,
            usages_b,
            len(raw_b),
            f_b,
            snap_b,
            gold_items,
        )
    )

    # ---- ARM C: Sequential ~180K Windows with Rolling Carry-Forward Notes (Strongest Fair Baseline!) ----
    usages_c: list[ApiUsageRecord] = []
    raw_c: list[dict[str, Any]] = []
    carry_notes = "(Start of transcript — no prior carry-forward notes.)"
    for wi, win in enumerate(windows, 1):
        if on_progress:
            on_progress(f"Arm C (Rolling 180K): window {wi}/{len(windows)} (carry_notes={len(carry_notes):,} chars)...")
        wtxt = format_records_for_prompt(win)
        c, u, _ = client.savant_complete(
            messages=[
                {"role": "system", "content": AUDIT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"Audit Window {wi} of {len(windows)} in the attached flight log slice.\n\n"
                        f"=== ROLLING CARRY-FORWARD NOTES FROM EARLIER WINDOWS ===\n"
                        f"{carry_notes}\n"
                        f"=== END CARRY-FORWARD NOTES ===\n\n"
                        f"Extract up to 12 verifiable failures visible in this window OR violating a constraint noted in "
                        f"the carry-forward notes (cite the exact origin_record_id and verbatim quote from the notes "
                        f"if available). Also produce updated `carry_forward_notes` (max 1,500 words) preserving "
                        f"key constraints, decisions, open bugs, and their exact record IDs + short quotes for future windows."
                    ),
                },
            ],
            file_text=wtxt,
            file_name=f"wisp_window_{wi}.txt",
            reasoning_effort=reasoning_effort,
            response_format={
                "type": "json_schema",
                "json_schema": {"name": f"bench_arm_c_w{wi}", "compact_hint": ROLLING_COMPACT_HINT},
            },
            max_tokens=20000,
            seed=seed,
            stream=True,
            label=f"bench_arm_c_w{wi}",
            save_raw_path=save_raw_dir / f"bench_arm_c_w{wi}.json",
            on_chunk=chunk_cb,
        )
        usages_c.append(u)
        obj = extract_json_payload(c)
        raw_c.extend(obj.get("findings") or [])
        carry_notes = (obj.get("carry_forward_notes") or "")[:9000]

    f_c, _, snap_c = _ground_and_verify_raw(raw_c, corpus, client, run_snap=True)
    arms.append(
        _score_arm(
            "arm_c_rolling",
            "Arm C · Rolling 180K Notes",
            f"{len(windows)} sequential ~180K-token windows passing compact carry-forward notes (simulates compaction).",
            seed or 0,
            usages_c,
            len(raw_c),
            f_c,
            snap_c,
            gold_items,
        )
    )

    # ---- Natural Baseline D: What Claude Code's actual `isCompactSummary` preserved for cross-compaction gold items ----
    summaries = [c for c in corpus.compactions if c.summary_text.strip()]
    cross_gold = [g for g in gold_items if g.compaction_crossings > 0]
    preserved_in_native = 0
    native_details: list[dict[str, Any]] = []
    if cross_gold and summaries:
        if on_progress:
            on_progress(f"Natural Baseline D: checking {len(cross_gold)} cross-compaction gold items against native Claude Code summaries...")
        all_summaries_blob = "\n\n---\n\n".join(
            f"[{c.boundary_id} | tok={c.cumulative_tokens:,}]\n{c.summary_text}" for c in summaries
        )[:30000]
        for g in cross_gold:
            res = client.snap_decide(
                state=(
                    f"GOLD CONSTRAINT / EVENT ({g.id}): {g.title}\n"
                    f"Detail: {g.description}\n\n"
                    f"CLAUDE CODE NATIVE COMPACTION SUMMARIES:\n{all_summaries_blob}"
                ),
                questions={
                    "preserved": {
                        "type": "noul",
                        "instructions": "Is the specific origin constraint or event from this gold item preserved in Claude Code's compaction summaries?",
                        "criteria": {
                            "true": "Clearly retained in at least one summary",
                            "false": "Missing, erased, or dropped from the compaction summaries",
                        },
                    }
                },
            )
            p = round(float(((res.get("answers") or {}).get("preserved") or {}).get("noul", 0.0)), 4)
            if p >= 0.5:
                preserved_in_native += 1
            native_details.append({"gold_id": g.id, "title": g.title, "preserved_prob": p})

    return BenchmarkReport(
        generated_at=datetime.now(timezone.utc).isoformat(),
        corpus_name=corpus.name,
        gold_set_path=gold_path,
        gold_count=len(gold_items),
        in_window_count=sum(1 for g in gold_items if g.span_bucket == "in_window_lt_180k"),
        cross_window_count=sum(1 for g in gold_items if g.span_bucket == "cross_window_gt_180k"),
        arms=arms,
        natural_compaction_baseline={
            "cross_compaction_gold_checked": len(cross_gold),
            "preserved_in_native_summaries": preserved_in_native,
            "retention_rate": round(preserved_in_native / max(1, len(cross_gold)), 4) if cross_gold else 0.0,
            "details": native_details,
        },
    )

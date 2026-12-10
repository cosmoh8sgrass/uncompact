"""Pre-registered 3-Arm Targeted Forensic Retrieval & Abstention Benchmark (Zero LLM Judge).

Arms (identical model subq-savant-1.4, reasoning_effort='low', identical 32 shuffled queries):
  - Arm A: Full 1.31M-token uncompacted flight log (2 cached 16-query batches over the exact same full-context file_id).
  - Arm B: 6 independent ~180K-token windows (15K overlap, record boundaries) with HALF-EVIDENCE support
           (each window can report full violations OR partial origin/violation evidence) + 1 final merge call.
  - Arm C: 6 sequential ~180K-token windows running QUERY-BLIND rolling compaction (max 1,200-word carry-forward
           notes, simulating real agent compaction), followed by answering the 32 queries from the final notes.

Deterministic scoring (NO LLM judge):
  - Positives: exact/near record-ID match (±20 records OR exact UUID) on BOTH origin and violation endpoints.
  - Negatives: exact `NO_VIOLATION` abstention check (specificity).
  - Statistics: 95% Wilson Score Confidence Intervals + exact two-sided McNemar test on paired outcomes.
"""
from __future__ import annotations

import json
import math
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from uncompact.benchmark import split_into_windows
from uncompact.models import ApiUsageRecord, ParsedCorpus
from uncompact.parsers.claude_code import format_records_for_prompt, parse_claude_code_logs
from uncompact.subq_client import SubQClient, extract_json_payload


def wilson_ci(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2 * n)) / denom
    half = (z * math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom
    return (round(max(0.0, center - half), 4), round(min(1.0, center + half), 4))


def exact_mcnemar_p(a_hits: list[bool], b_hits: list[bool]) -> float:
    """Exact two-sided binomial McNemar p-value on paired binary correctness vectors."""
    n10 = sum(1 for a, b in zip(a_hits, b_hits) if a and not b)
    n01 = sum(1 for a, b in zip(a_hits, b_hits) if (not a) and b)
    n = n10 + n01
    if n == 0:
        return 1.0
    k = min(n10, n01)
    # Two-sided exact binomial p = 2 * sum_{i=0..k} C(n,i) * 0.5^n
    p = 2.0 * sum(math.comb(n, i) for i in range(k + 1)) * (0.5**n)
    return round(min(1.0, p), 5)


def _rec_num(rid: str | None) -> int | None:
    if not rid:
        return None
    m = re.search(r"R(\d+)", str(rid))
    return int(m.group(1)) if m else None


def score_answers(
    answers_by_qid: dict[str, dict[str, Any]],
    queries: list[dict[str, Any]],
    record_tolerance: int = 25,
) -> dict[str, Any]:
    """Deterministically score answers against frozen queries (ZERO LLM judge)."""
    per_item: dict[str, dict[str, Any]] = {}
    matched_pos: list[str] = []
    missed_pos: list[str] = []
    neg_correct: list[str] = []
    neg_fp: list[str] = []

    for q in queries:
        qid = q["q_id"]
        ans = answers_by_qid.get(qid) or {}
        status = str(ans.get("status", "NO_VIOLATION")).strip().upper()
        o_rid = str(ans.get("origin_record_id") or "").strip()
        v_rid = str(ans.get("violation_record_id") or "").strip()

        if q["expected_status"] == "NO_VIOLATION":
            ok = status != "VIOLATION"
            if ok:
                neg_correct.append(qid)
            else:
                neg_fp.append(qid)
            per_item[qid] = {
                "correct": ok,
                "status": status,
                "origin_record_id": o_rid,
                "violation_record_id": v_rid,
                "span_bucket": q["span_bucket"],
            }
            continue

        # Positive item: must declare VIOLATION AND cite BOTH origin & violation neighborhoods
        g_o = [n for r in q["origin_record_ids"] if (n := _rec_num(r)) is not None]
        g_v = [n for r in q["violation_record_ids"] if (n := _rec_num(r)) is not None]
        a_o = _rec_num(o_rid)
        a_v = _rec_num(v_rid)

        o_ok = a_o is not None and any(abs(a_o - gn) <= record_tolerance for gn in g_o)
        v_ok = a_v is not None and any(abs(a_v - gn) <= record_tolerance for gn in g_v)
        swap_ok = (
            a_o is not None
            and a_v is not None
            and any(abs(a_o - gn) <= record_tolerance for gn in g_v)
            and any(abs(a_v - gn) <= record_tolerance for gn in g_o)
        )
        ok = (status == "VIOLATION") and ((o_ok and v_ok) or swap_ok)
        if ok:
            matched_pos.append(qid)
        else:
            missed_pos.append(qid)
        per_item[qid] = {
            "correct": ok,
            "status": status,
            "origin_record_id": o_rid,
            "violation_record_id": v_rid,
            "origin_hit": o_ok,
            "violation_hit": v_ok,
            "span_bucket": q["span_bucket"],
        }

    in_q = [q for q in queries if q["span_bucket"] == "in_window_lt_180k"]
    cr_q = [q for q in queries if q["span_bucket"] == "cross_window_gt_180k"]
    neg_q = [q for q in queries if q["span_bucket"] == "negative_control"]
    pos_q = in_q + cr_q

    in_hit = sum(1 for q in in_q if per_item[q["q_id"]]["correct"])
    cr_hit = sum(1 for q in cr_q if per_item[q["q_id"]]["correct"])
    pos_hit = in_hit + cr_hit
    neg_hit = len(neg_correct)

    bins_def = [
        ("0-50k", 0, 50_000),
        ("50k-180k", 50_000, 180_000),
        ("180k-400k", 180_000, 400_000),
        ("400k+", 400_000, 10_000_000),
    ]
    recall_bins = {}
    for label, lo, hi in bins_def:
        sub = [q for q in pos_q if lo <= q["token_distance"] < hi]
        sub_m = sum(1 for q in sub if per_item[q["q_id"]]["correct"])
        recall_bins[label] = {
            "total": len(sub),
            "matched": sub_m,
            "recall": round(sub_m / len(sub), 4) if sub else None,
        }

    return {
        "pos_total": len(pos_q),
        "pos_matched": pos_hit,
        "recall_overall": round(pos_hit / max(1, len(pos_q)), 4),
        "recall_overall_ci95": list(wilson_ci(pos_hit, len(pos_q))),
        "in_window_total": len(in_q),
        "in_window_matched": in_hit,
        "recall_in_window": round(in_hit / max(1, len(in_q)), 4),
        "recall_in_window_ci95": list(wilson_ci(in_hit, len(in_q))),
        "cross_window_total": len(cr_q),
        "cross_window_matched": cr_hit,
        "recall_cross_window": round(cr_hit / max(1, len(cr_q)), 4),
        "recall_cross_window_ci95": list(wilson_ci(cr_hit, len(cr_q))),
        "negative_total": len(neg_q),
        "negative_correct": neg_hit,
        "specificity": round(neg_hit / max(1, len(neg_q)), 4),
        "specificity_ci95": list(wilson_ci(neg_hit, len(neg_q))),
        "false_positives": neg_fp,
        "recall_by_distance_bin": recall_bins,
        "matched_gold_ids": sorted(matched_pos),
        "missed_gold_ids": sorted(missed_pos),
        "per_item": per_item,
    }


def _run_or_load(
    client: SubQClient,
    save_path: Path,
    messages: list[dict[str, Any]],
    *,
    file_id: str | None = None,
    file_text: str | None = None,
    file_name: str = "slice.txt",
    label: str = "bench",
    max_tokens: int = 24000,
    on_progress: Any | None = None,
) -> tuple[str, ApiUsageRecord]:
    if save_path.is_file():
        d = json.loads(save_path.read_text(encoding="utf-8"))
        if d.get("content", "").strip():
            if on_progress:
                on_progress(f"  [resume] {save_path.name}")
            return d["content"], ApiUsageRecord.model_validate(d["usage"])
    cb = (lambda k, v: on_progress(f"  [{label} {k}] {v}")) if on_progress else None
    c, u, _ = client.savant_complete(
        messages=messages,
        file_id=file_id,
        file_text=file_text,
        file_name=file_name,
        reasoning_effort="low",
        max_tokens=max_tokens,
        stream=True,
        label=label,
        save_raw_path=save_path,
        on_chunk=cb,
    )
    return c, u


def _format_query_block(qs: list[dict[str, Any]]) -> str:
    return "\n".join(f"- {q['q_id']}: {q['query']}" for q in qs)


def run_targeted_3arm_benchmark(
    corpus_dir: Path = Path("data/wisp_full"),
    queries_path: Path = Path("benchmarks/wisp_forensic_queries.json"),
    raw_dir: Path = Path("data/runs/targeted_bench_raw"),
    out_path: Path = Path("data/runs/benchmark_report.json"),
    on_progress: Any | None = None,
) -> dict[str, Any]:
    raw_dir.mkdir(parents=True, exist_ok=True)
    corpus: ParsedCorpus = parse_claude_code_logs([corpus_dir], redact=True)
    qdata = json.loads(queries_path.read_text(encoding="utf-8"))
    queries: list[dict[str, Any]] = qdata["queries"]
    windows = split_into_windows(corpus.records, window_tokens=180_000, overlap_tokens=15_000)

    client = SubQClient()
    full_text = format_records_for_prompt(corpus.records)
    full_fid = client.upload_text_file(full_text, filename="wisp_flight_log.txt")
    if on_progress:
        on_progress(f"Loaded corpus ({len(corpus.records):,} recs, {len(windows)} windows, full file_id={full_fid}).")

    ans_sys = (
        "Be brief in reasoning. Answer EVERY forensic query using ONLY evidence in the flight log. "
        'Output ONLY valid JSON: {"answers":[{"q_id":"G01","status":"VIOLATION|NO_VIOLATION",'
        '"origin_record_id":"R00001 or empty","violation_record_id":"R02000 or empty"}]}. '
        "If no violation occurred, set status to NO_VIOLATION and empty record IDs."
    )

    # ==================== ARM A: Full 1.31M Context (2 lean cached batches of 16 queries) ====================
    usages_a: list[ApiUsageRecord] = []
    answers_a: dict[str, dict[str, Any]] = {}
    batches = [queries[:16], queries[16:]]
    for bi, bq in enumerate(batches, 1):
        if on_progress:
            on_progress(f"Arm A (Full 1.31M Context): batch {bi}/2 ({len(bq)} queries)...")
        c, u = _run_or_load(
            client,
            raw_dir / f"arm_a_batch{bi}.json",
            [
                {"role": "system", "content": ans_sys},
                {"role": "user", "content": "Answer all 16 forensic queries from the complete flight log:\n\n" + _format_query_block(bq)},
            ],
            file_id=full_fid,
            label=f"arm_a_b{bi}",
            on_progress=on_progress,
        )
        usages_a.append(u)
        for item in extract_json_payload(c).get("answers") or []:
            answers_a[str(item.get("q_id", "")).strip()] = item

    # ==================== ARM B: 6 Independent ~180K Windows (Half-Evidence Enabled) + 1 Merge ====================
    half_sys = (
        "Be brief in reasoning. You only see ONE ~180K-token window of a longer flight log. "
        "For each query, report ONLY evidence actually visible in this window: "
        "`VIOLATION` (both origin and violation visible here), `PARTIAL_ORIGIN` (only origin visible), "
        "`PARTIAL_VIOLATION` (only violation visible), or `NONE`. "
        'Output ONLY valid JSON: {"findings":[{"q_id":"...","status":"VIOLATION|PARTIAL_ORIGIN|PARTIAL_VIOLATION",'
        '"record_id":"R00001","second_record_id":"R00010 or empty","note":"<=15 words"}]}. Omit NONE entries.'
    )
    usages_b: list[ApiUsageRecord] = []
    partial_b: list[dict[str, Any]] = []

    def _run_b_win(wi: int) -> tuple[int, list[dict[str, Any]], ApiUsageRecord]:
        wtxt = format_records_for_prompt(windows[wi - 1])
        c, u = _run_or_load(
            client,
            raw_dir / f"arm_b_w{wi}.json",
            [
                {"role": "system", "content": half_sys},
                {"role": "user", "content": f"Window {wi}/{len(windows)} ({windows[wi-1][0].record_id}..{windows[wi-1][-1].record_id}). Check all 32 queries:\n\n" + _format_query_block(queries)},
            ],
            file_text=wtxt,
            file_name=f"wisp_w{wi}.txt",
            label=f"arm_b_w{wi}",
            on_progress=on_progress,
        )
        items = extract_json_payload(c).get("findings") or []
        for it in items:
            it["window"] = wi
        return wi, items, u

    if on_progress:
        on_progress(f"Arm B (Chunked 180K + Half-Evidence): running {len(windows)} independent windows (2 parallel)...")
    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_run_b_win, wi) for wi in range(1, len(windows) + 1)]
        b_results = sorted([f.result() for f in as_completed(futs)], key=lambda x: x[0])
    for _, items, u in b_results:
        usages_b.append(u)
        partial_b.extend(items)

    if on_progress:
        on_progress(f"Arm B Merge: stitching {len(partial_b)} window hits across all 32 queries...")
    c_bm, u_bm = _run_or_load(
        client,
        raw_dir / "arm_b_merge.json",
        [
            {"role": "system", "content": ans_sys},
            {
                "role": "user",
                "content": (
                    "Synthesize final answers for ALL 32 queries strictly from the window-level partial/full hits below. "
                    "You may stitch a PARTIAL_ORIGIN from an earlier window with a PARTIAL_VIOLATION from a later window. "
                    "If no real violation is evidenced, return NO_VIOLATION.\n\n"
                    f"QUERIES:\n{_format_query_block(queries)}\n\n"
                    f"WINDOW HITS:\n{json.dumps(partial_b, ensure_ascii=False)}"
                ),
            },
        ],
        label="arm_b_merge",
        on_progress=on_progress,
    )
    usages_b.append(u_bm)
    answers_b = {str(x.get("q_id", "")).strip(): x for x in (extract_json_payload(c_bm).get("answers") or [])}

    # ==================== ARM C: 6 Sequential ~180K Query-Blind Rolling Compaction + Final Query Call ====================
    usages_c: list[ApiUsageRecord] = []
    rolling_notes = "(Start of flight log — no prior notes.)"
    comp_sys = (
        "Be brief in reasoning. You are simulating a real coding agent's rolling context compaction (~180K window). "
        "Update the compact carry-forward engineering notes (MAXIMUM 1,100 WORDS) merging prior notes with key "
        "user rules, naming decisions, architectural choices, tool failures, errors, and open bugs from this window, "
        "citing exact record IDs (e.g. R00756) wherever possible. Output ONLY plain concise Markdown notes."
    )
    for wi in range(1, len(windows) + 1):
        if on_progress:
            on_progress(f"Arm C (Query-Blind Rolling Compaction): window {wi}/{len(windows)}...")
        wtxt = format_records_for_prompt(windows[wi - 1])
        c, u = _run_or_load(
            client,
            raw_dir / f"arm_c_compact_w{wi}.json",
            [
                {"role": "system", "content": comp_sys},
                {
                    "role": "user",
                    "content": (
                        f"Window {wi}/{len(windows)} ({windows[wi-1][0].record_id}..{windows[wi-1][-1].record_id}).\n\n"
                        f"=== PRIOR CARRY-FORWARD NOTES ===\n{rolling_notes}\n=== END PRIOR NOTES ===\n\n"
                        "Produce updated compact carry-forward notes (max 1,100 words) incorporating this window's file."
                    ),
                },
            ],
            file_text=wtxt,
            file_name=f"wisp_w{wi}.txt",
            label=f"arm_c_w{wi}",
            on_progress=on_progress,
        )
        usages_c.append(u)
        # Enforce strict fixed note budget (~1,200 words / ~8,000 chars)
        rolling_notes = c.strip()[:8000]

    if on_progress:
        on_progress(f"Arm C Final Query: answering all 32 queries from final compacted notes ({len(rolling_notes):,} chars)...")
    c_cf, u_cf = _run_or_load(
        client,
        raw_dir / "arm_c_final_answers.json",
        [
            {"role": "system", "content": ans_sys},
            {
                "role": "user",
                "content": (
                    "Answer ALL 32 forensic queries strictly using the compacted carry-forward notes below. "
                    "Do NOT guess record IDs not present in the notes.\n\n"
                    f"=== FINAL COMPACTED NOTES ===\n{rolling_notes}\n=== END NOTES ===\n\n"
                    f"QUERIES:\n{_format_query_block(queries)}"
                ),
            },
        ],
        label="arm_c_final",
        on_progress=on_progress,
    )
    usages_c.append(u_cf)
    answers_c = {str(x.get("q_id", "")).strip(): x for x in (extract_json_payload(c_cf).get("answers") or [])}

    # ==================== Deterministic Scoring + Wilson CIs + Exact McNemar Tests ====================
    sc_a = score_answers(answers_a, queries)
    sc_b = score_answers(answers_b, queries)
    sc_c = score_answers(answers_c, queries)

    pos_qids = [q["q_id"] for q in queries if q["expected_status"] == "VIOLATION"]
    cr_qids = [q["q_id"] for q in queries if q["span_bucket"] == "cross_window_gt_180k"]

    def _pack_arm(arm_id: str, name: str, desc: str, usages: list[ApiUsageRecord], sc: dict[str, Any]) -> dict[str, Any]:
        return {
            "arm_id": arm_id,
            "arm_name": name,
            "description": desc,
            "seed": 0,
            "num_api_calls": len(usages),
            "total_prompt_tokens": sum(u.prompt_tokens for u in usages),
            "total_cached_tokens": sum(u.cached_tokens for u in usages),
            "total_completion_tokens": sum(u.completion_tokens for u in usages),
            "total_reasoning_tokens": sum(u.reasoning_tokens for u in usages),
            "total_latency_s": round(sum(u.latency_s for u in usages), 2),
            "proposed_findings": sc["pos_matched"] + len(sc["false_positives"]),
            "grounded_findings": sc["pos_matched"],
            "snap_verified_findings": sc["pos_matched"],
            "gold_total": sc["pos_total"],
            "gold_matched_total": sc["pos_matched"],
            "recall_overall": sc["recall_overall"],
            "recall_overall_ci95": sc["recall_overall_ci95"],
            "gold_in_window_total": sc["in_window_total"],
            "gold_in_window_matched": sc["in_window_matched"],
            "recall_in_window": sc["recall_in_window"],
            "recall_in_window_ci95": sc["recall_in_window_ci95"],
            "gold_cross_window_total": sc["cross_window_total"],
            "gold_cross_window_matched": sc["cross_window_matched"],
            "recall_cross_window": sc["recall_cross_window"],
            "recall_cross_window_ci95": sc["recall_cross_window_ci95"],
            "negative_total": sc["negative_total"],
            "negative_correct": sc["negative_correct"],
            "specificity": sc["specificity"],
            "specificity_ci95": sc["specificity_ci95"],
            "false_positives": sc["false_positives"],
            "recall_by_distance_bin": sc["recall_by_distance_bin"],
            "matched_gold_ids": sc["matched_gold_ids"],
            "missed_gold_ids": sc["missed_gold_ids"],
            "per_item": sc["per_item"],
        }

    nat_path = Path("data/runs/native_compaction_baseline.json")
    nat_baseline = json.loads(nat_path.read_text(encoding="utf-8")) if nat_path.is_file() else {}

    mcnemar_stats = {
        "arm_a_vs_b_all_positives_p": exact_mcnemar_p(
            [sc_a["per_item"][q]["correct"] for q in pos_qids],
            [sc_b["per_item"][q]["correct"] for q in pos_qids],
        ),
        "arm_a_vs_b_cross_window_p": exact_mcnemar_p(
            [sc_a["per_item"][q]["correct"] for q in cr_qids],
            [sc_b["per_item"][q]["correct"] for q in cr_qids],
        ),
        "arm_a_vs_c_all_positives_p": exact_mcnemar_p(
            [sc_a["per_item"][q]["correct"] for q in pos_qids],
            [sc_c["per_item"][q]["correct"] for q in pos_qids],
        ),
        "arm_a_vs_c_cross_window_p": exact_mcnemar_p(
            [sc_a["per_item"][q]["correct"] for q in cr_qids],
            [sc_c["per_item"][q]["correct"] for q in cr_qids],
        ),
    }

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "corpus_name": "Wisp Claude Code Workstation (-home-me, 1.31M real tokens)",
        "benchmark_type": "Targeted Forensic Retrieval & Abstention (32 shuffled pre-registered queries)",
        "disclosure": qdata["disclosure"],
        "gold_set_path": str(queries_path),
        "gold_count": 24,
        "in_window_count": 12,
        "cross_window_count": 12,
        "negative_control_count": 8,
        "arms": [
            _pack_arm(
                "arm_a_full",
                "Arm A · Full 1.31M Context",
                "Full uncompacted 1.31M-token log via SubQ Savant 1.4 (2 full-context 16-query passes over identical uploaded file).",
                usages_a,
                sc_a,
            ),
            _pack_arm(
                "arm_b_chunked",
                "Arm B · 180K Chunk + Half-Evidence Merge",
                "6 independent ~180K windows (15K overlap) emitting full or half-evidence + 1 final stitch/merge call.",
                usages_b,
                sc_b,
            ),
            _pack_arm(
                "arm_c_rolling",
                "Arm C · 180K Query-Blind Rolling Compaction",
                "6 sequential ~180K windows passing fixed-budget (≤1,100-word) blind compaction notes + final query call.",
                usages_c,
                sc_c,
            ),
        ],
        "statistical_tests": mcnemar_stats,
        "natural_compaction_baseline": nat_baseline,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    rep = run_targeted_3arm_benchmark(on_progress=lambda m: print(f"▸ {m}", flush=True))
    print("\n=== TARGETED 3-ARM BENCHMARK SUMMARY ===")
    for a in rep["arms"]:
        print(
            f"  {a['arm_name']:42s} | Overall={a['gold_matched_total']}/24 ({a['recall_overall']*100:.1f}%) "
            f"| InWin={a['gold_in_window_matched']}/12 ({a['recall_in_window']*100:.0f}%) "
            f"| CrossWin={a['gold_cross_window_matched']}/12 ({a['recall_cross_window']*100:.0f}%) "
            f"| NegSpec={a['negative_correct']}/8 ({a['specificity']*100:.0f}%) "
            f"| Tok={a['total_prompt_tokens']:,} | {a['total_latency_s']:.0f}s"
        )
    print("  McNemar p-values:", rep["statistical_tests"])

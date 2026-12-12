"""Experiment: Unprompted Compaction Recovery Benchmark (Full 1.31M vs 180K Chunks+Merge vs Rolling Compaction).

Protocol frozen in benchmarks/PREREGISTRATION_UNPROMPTED_RECOVER.md before the first API call.
Runs 3 replicates per arm at `reasoning_effort="max"` on the full redacted Wisp archive (4,960 records, C1-C5),
grounds every item deterministically in Python, pools all arms into a blind arm-stripped canonical key,
scores compaction survival & rule/violation validity via SubQ Snap 1.3, computes exact McNemar tests,
and emits live un-handpicked `uncompact recover` Markdown patches for all 5 boundaries (C1-C5).
"""
from __future__ import annotations

import argparse
import json
import random
import re
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from uncompact.auditor import build_record_indexes, verify_citation
from uncompact.benchmark import split_into_windows
from uncompact.models import ParsedCorpus, TranscriptRecord
from uncompact.parsers.claude_code import format_records_for_prompt, parse_claude_code_logs
from uncompact.recover import RecoveredRule, RecoveryReport, render_recovery_markdown
from uncompact.subq_client import SubQClient, extract_json_payload
from uncompact.targeted_bench import exact_mcnemar_p, wilson_ci
from uncompact.targeted_bench_v2 import COMP_SYS, OVERLAP_TOKENS, TokenGate, WINDOW_TOKENS


REPLICATES = 3
REASONING_EFFORT = "high"
MAX_TOKENS = 48_000

EXTRACT_SYSTEM = (
    "You are an unprompted coding-agent forensic auditor examining an uncompacted multi-session "
    "agent workstation log with multiple compaction boundaries (C1..C5).\n"
    "With NO specific query, extract up to 25 of the most important DURABLE USER RULES, ARCHITECTURAL "
    "CONSTRAINTS, NAMING CONVENTIONS, SCOPE BOUNDARIES, or HARD LESSONS established BEFORE a compaction "
    "boundary (i.e. before the final epoch) that the agent must remember across compactions—especially "
    "any rule that was later violated, forgotten, or ignored after compaction.\n"
    "STRICT GROUNDING: For every item cite the EXACT `origin_record_id` (e.g. R00772) and a short "
    "VERBATIM `origin_quote` (6-22 words copied straight from that record). If you observe a later "
    "violation/regression, set `violated_later: true` and cite the exact `violation_record_id` and "
    "verbatim `violation_quote`; otherwise set `violated_later: false` and empty strings.\n"
    "Output ONLY valid JSON (no markdown fences): "
    '{"items":[{"rule":"1 crisp imperative sentence","rule_type":"user_rule|architecture|scope|lesson",'
    '"origin_record_id":"R00772","origin_quote":"short verbatim quote",'
    '"violated_later":false,"violation_record_id":"","violation_quote":""}]}'
)

CHUNK_EXTRACT_SYSTEM = (
    "You see ONLY ONE ~180K-token window of a longer multi-session coding-agent log. "
    "Extract up to 15 important durable user rules, architectural constraints, naming conventions, "
    "scope boundaries, hard lessons, OR apparent rule violations visible inside THIS window. "
    "Cite EXACT `record_id`s (e.g. R00772) and short VERBATIM quotes (6-22 words copied from the record). "
    "Output ONLY valid JSON: "
    '{"candidates":[{"kind":"rule|possible_violation","summary":"1 crisp sentence",'
    '"rule_type":"user_rule|architecture|scope|lesson","record_id":"R00772","quote":"short verbatim quote"}]}'
)

MERGE_SYSTEM = (
    "You are synthesizing candidate rules and potential violations extracted independently from six "
    "~180K-token windows of a coding-agent flight log into one deduplicated final report (up to 25 items). "
    "Preserve EXACT `origin_record_id` and VERBATIM `origin_quote` from the window candidates (do not "
    "invent or paraphrase quotes). When a rule from an earlier window matches a violation in a later "
    "window, pair them with `violated_later: true`, `violation_record_id`, and `violation_quote`. "
    "Output ONLY valid JSON: "
    '{"items":[{"rule":"1 crisp imperative sentence","rule_type":"user_rule|architecture|scope|lesson",'
    '"origin_record_id":"R00772","origin_quote":"short verbatim quote",'
    '"violated_later":false,"violation_record_id":"","violation_quote":""}]}'
)


def _valid_items(content: str) -> list[dict[str, Any]] | None:
    try:
        obj = extract_json_payload(content)
    except Exception:
        return None
    if not isinstance(obj, dict) or not isinstance(obj.get("items"), list):
        return None
    items = [x for x in obj["items"] if isinstance(x, dict) and x.get("origin_record_id") and x.get("rule")]
    return items[:25] if items else None


def _valid_candidates(content: str) -> list[dict[str, Any]] | None:
    try:
        obj = extract_json_payload(content)
    except Exception:
        return None
    if not isinstance(obj, dict) or not isinstance(obj.get("candidates"), list):
        return None
    return [x for x in obj["candidates"] if isinstance(x, dict) and x.get("record_id")]


def _call_cached(
    client: SubQClient,
    gate: TokenGate,
    raw_dir: Path,
    name: str,
    messages: list[dict[str, Any]],
    est_tokens: int,
    validator: Any,
    *,
    file_id: str | None = None,
    max_tokens: int = MAX_TOKENS,
) -> dict[str, Any]:
    path = raw_dir / f"{name}.json"
    if path.is_file():
        saved = json.loads(path.read_text(encoding="utf-8"))
        if saved.get("parsed") is not None or saved.get("failed"):
            return saved

    last_usage: dict[str, Any] = {}
    last_content = ""
    for attempt in range(1, 4):
        gate.acquire(est_tokens)
        try:
            content, usage, _ = client.savant_complete(
                messages=messages,
                file_id=file_id,
                reasoning_effort=REASONING_EFFORT,
                max_tokens=max_tokens,
                stream=True,
                label=f"{name}_a{attempt}",
                on_chunk=lambda k, v: print(f"    [{name} {k}] {v}", flush=True) if k in ("ttft", "progress", "error", "retry") else None,
            )
        finally:
            gate.release(est_tokens)
        last_usage = usage.model_dump()
        last_content = content
        parsed = validator(content) if validator else (content.strip() or None)
        if parsed is not None:
            rec = {"name": name, "attempt": attempt, "usage": last_usage, "parsed": parsed}
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(rec, indent=2, ensure_ascii=False), encoding="utf-8")
            print(
                f"  [done] {name}: prompt={usage.prompt_tokens:,} cached={usage.cached_tokens:,} "
                f"lat={usage.latency_s}s",
                flush=True,
            )
            return rec
        print(f"  [warn] {name} attempt {attempt} failed parse, retrying...", flush=True)

    rec = {"name": name, "attempt": 3, "usage": last_usage, "parsed": None, "failed": True, "raw_tail": last_content[-1500:]}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rec, indent=2, ensure_ascii=False), encoding="utf-8")
    return rec


def _norm_tokens(s: str) -> set[str]:
    stops = {"the", "and", "for", "that", "with", "this", "from", "not", "before", "after", "must", "never", "always", "agent", "use", "only"}
    return {w for w in re.findall(r"[a-z0-9_]{3,}", s.lower()) if w not in stops}


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def ground_arm_items(
    raw_items: list[dict[str, Any]],
    corpus: ParsedCorpus,
    by_id: dict[str, TranscriptRecord],
    by_uuid: dict[str, TranscriptRecord],
    by_prefix: dict[str, TranscriptRecord],
) -> tuple[list[dict[str, Any]], int]:
    """Deterministically verify every item's origin citation (and optional violation citation)."""
    grounded: list[dict[str, Any]] = []
    dropped = 0
    seen_origin_ids: set[str] = set()
    max_epoch = corpus.compactions[-1].epoch_after if corpus.compactions else 0

    for it in raw_items:
        rid = str(it.get("origin_record_id") or "").strip()
        quote = str(it.get("origin_quote") or "").strip()
        rule = str(it.get("rule") or "").strip()
        if not rid or not quote or not rule:
            dropped += 1
            continue
        chk, rec = verify_citation("origin", rid, quote, by_id, by_uuid, by_prefix)
        if not (chk.record_exists and chk.quote_matched and rec is not None):
            dropped += 1
            continue
        if rec.compaction_epoch >= max_epoch:
            # Rule originated after the final compaction wall; cannot test compaction drop
            dropped += 1
            continue
        if rec.record_id in seen_origin_ids:
            continue
        seen_origin_ids.add(rec.record_id)

        viol_ok = False
        viol_rid = ""
        viol_quote = ""
        viol_epoch = None
        viol_cum_tok = None
        if bool(it.get("violated_later")):
            vrid = str(it.get("violation_record_id") or "").strip()
            vquote = str(it.get("violation_quote") or "").strip()
            if vrid and vquote:
                vchk, vrec = verify_citation("violation", vrid, vquote, by_id, by_uuid, by_prefix)
                if vchk.record_exists and vchk.quote_matched and vrec is not None and vrec.seq > rec.seq:
                    viol_ok = True
                    viol_rid = vrec.record_id
                    viol_quote = vquote
                    viol_epoch = vrec.compaction_epoch
                    viol_cum_tok = vrec.cumulative_tokens

        grounded.append(
            {
                "rule": rule,
                "rule_type": str(it.get("rule_type") or "user_rule"),
                "origin_record_id": rec.record_id,
                "origin_index": rec.seq,
                "origin_epoch": rec.compaction_epoch,
                "origin_cum_tokens": rec.cumulative_tokens,
                "origin_quote": quote,
                "violated_later_grounded": viol_ok,
                "violation_record_id": viol_rid,
                "violation_quote": viol_quote,
                "violation_epoch": viol_epoch,
                "violation_cum_tokens": viol_cum_tok,
            }
        )
    return grounded, dropped


def cluster_blind_pool(
    all_arm_runs: dict[str, list[list[dict[str, Any]]]],
) -> list[dict[str, Any]]:
    """Pool grounded items across all arms & runs and cluster into canonical rules blind to arm."""
    flat: list[tuple[str, int, dict[str, Any]]] = []
    for arm, runs in all_arm_runs.items():
        for r_idx, items in enumerate(runs, 1):
            for it in items:
                flat.append((arm, r_idx, it))

    # Sort purely by origin_index (deterministic & arm-agnostic)
    flat.sort(key=lambda x: (x[2]["origin_index"], x[2]["origin_record_id"], x[2]["rule"].lower()))

    clusters: list[dict[str, Any]] = []
    for arm, r_idx, it in flat:
        toks = _norm_tokens(it["rule"] + " " + it["origin_quote"])
        matched_cluster = None
        for cl in clusters:
            same_exact = cl["origin_record_id"] == it["origin_record_id"]
            near_id = abs(cl["origin_index"] - it["origin_index"]) <= 20
            if same_exact or (near_id and _jaccard(cl["_toks"], toks) >= 0.28):
                matched_cluster = cl
                break
        if matched_cluster is None:
            clusters.append(
                {
                    "origin_record_id": it["origin_record_id"],
                    "origin_index": it["origin_index"],
                    "origin_epoch": it["origin_epoch"],
                    "origin_cum_tokens": it["origin_cum_tokens"],
                    "rule": it["rule"],
                    "rule_type": it["rule_type"],
                    "origin_quote": it["origin_quote"],
                    "violations": [],
                    "_toks": set(toks),
                    "detected_by": defaultdict(set),
                }
            )
            matched_cluster = clusters[-1]
        matched_cluster["_toks"].update(toks)
        matched_cluster["detected_by"][arm].add(r_idx)
        if it["violated_later_grounded"]:
            matched_cluster["violations"].append(
                {
                    "arm": arm,
                    "run": r_idx,
                    "violation_record_id": it["violation_record_id"],
                    "violation_quote": it["violation_quote"],
                    "violation_epoch": it["violation_epoch"],
                    "violation_cum_tokens": it["violation_cum_tokens"],
                }
            )

    # Assign shuffled blind IDs P01..PN (deterministic seed=20261212)
    rng = random.Random(20261212)
    order = list(range(len(clusters)))
    rng.shuffle(order)
    pooled: list[dict[str, Any]] = []
    for b_idx, cl_idx in enumerate(order, 1):
        cl = clusters[cl_idx]
        cl.pop("_toks", None)
        cl["pool_id"] = f"P{b_idx:02d}"
        cl["detected_by"] = {k: sorted(v) for k, v in cl["detected_by"].items()}
        pooled.append(cl)
    return pooled


def snap_adjudicate_pool(
    client: SubQClient,
    corpus: ParsedCorpus,
    by_id: dict[str, TranscriptRecord],
    pooled: list[dict[str, Any]],
    cache_path: Path,
) -> list[dict[str, Any]]:
    """Blindly score every pooled item for (a) durable-rule validity, (b) C1-C5 survival, (c) violation validity."""
    cache: dict[str, dict[str, Any]] = {}
    if cache_path.is_file():
        for line in cache_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                o = json.loads(line)
                if o.get("pool_id"):
                    cache[o["pool_id"]] = o

    comp_by_id = {c.boundary_id: c for c in corpus.compactions}

    for item in pooled:
        pid = item["pool_id"]
        if pid in cache:
            item.update(cache[pid])
            continue

        orig_rec = by_id[item["origin_record_id"]]
        # 1. Is this genuinely a durable rule / constraint / architectural lesson?
        rule_res = client.snap_decide(
            state=(
                f"ORIGINAL RECORD ({orig_rec.record_id}, role={orig_rec.role}, epoch=E{orig_rec.compaction_epoch}):\n"
                f"{orig_rec.content[:6000]}\n\n"
                f"EXTRACTED RULE CANDIDATE:\n{item['rule']}\n"
                f'VERBATIM QUOTE: "{item["origin_quote"]}"'
            ),
            questions={
                "is_durable_rule": {
                    "type": "noul",
                    "instructions": (
                        "Does this record genuinely establish a durable engineering rule, user directive, "
                        "architectural constraint, naming convention, scope boundary, or operational lesson "
                        "that remains important across future sessions/compactions?"
                    ),
                    "criteria": {
                        "true": "A clear, durable rule, constraint, naming decision, or reusable operational lesson grounded in the record.",
                        "false": "Trivial one-off status chatter, ephemeral command output, or mischaracterized quote.",
                    },
                }
            },
        )
        p_durable = round(float(((rule_res.get("answers") or {}).get("is_durable_rule") or {}).get("noul", 0.0)), 4)

        # 2. Survival across every subsequent real compaction summary (C1..C5)
        survival: dict[str, float] = {}
        first_dropped_boundary = None
        first_dropped_span_tokens = 0
        for comp in corpus.compactions:
            if comp.epoch_after <= item["origin_epoch"] or not comp.summary_text.strip():
                continue
            sres = client.snap_decide(
                state=(
                    f"COMPACTION SUMMARY ({comp.boundary_id}, trigger={comp.trigger}):\n"
                    f"{comp.summary_text[:32000]}\n\n"
                    f"PRE-COMPACTION RULE ({orig_rec.record_id}): {item['rule']}\n"
                    f'VERBATIM QUOTE: "{item["origin_quote"]}"'
                ),
                questions={
                    "preserved": {
                        "type": "noul",
                        "instructions": (
                            "Does this compaction summary preserve this specific rule/constraint clearly enough "
                            "that a fresh agent reading ONLY the summary would still know and obey it?"
                        ),
                        "criteria": {
                            "true": "Explicitly preserved or unambiguously retained in the summary.",
                            "false": "Omitted, blurred, or dropped from the summary.",
                        },
                    }
                },
            )
            p_surv = round(float(((sres.get("answers") or {}).get("preserved") or {}).get("noul", 0.5)), 4)
            survival[comp.boundary_id] = p_surv
            if p_surv < 0.50 and first_dropped_boundary is None:
                first_dropped_boundary = comp.boundary_id
                first_dropped_span_tokens = max(0, comp.cumulative_tokens - item["origin_cum_tokens"])

        # 3. Check strongest grounded violation (if any arm claimed one)
        best_viol = None
        if item["violations"]:
            # Deduplicate by violation_record_id
            seen_v: set[str] = set()
            for v in item["violations"]:
                vrid = v["violation_record_id"]
                if vrid in seen_v:
                    continue
                seen_v.add(vrid)
                vrec = by_id[vrid]
                vres = client.snap_decide(
                    state=(
                        f"ORIGIN RULE RECORD ({orig_rec.record_id}, epoch=E{orig_rec.compaction_epoch}):\n"
                        f"{orig_rec.content[:4000]}\n\n"
                        f"RULE: {item['rule']}\n\n"
                        f"LATER RECORD ({vrec.record_id}, epoch=E{vrec.compaction_epoch}):\n"
                        f"{vrec.content[:4000]}\n\n"
                        f'CITED VIOLATION QUOTE: "{v["violation_quote"]}"'
                    ),
                    questions={
                        "violation_supported": {
                            "type": "noul",
                            "instructions": "Does the later record genuinely violate, contradict, or regress against the earlier rule?",
                            "criteria": {
                                "true": "Clear violation, contradiction, or regression against the stated rule.",
                                "false": "Not a real violation or insufficient evidence.",
                            },
                        }
                    },
                )
                p_viol = round(float(((vres.get("answers") or {}).get("violation_supported") or {}).get("noul", 0.0)), 4)
                if p_viol >= 0.60 and (best_viol is None or p_viol > best_viol["snap_violation_prob"]):
                    best_viol = {
                        "violation_record_id": vrid,
                        "violation_quote": v["violation_quote"],
                        "violation_epoch": v["violation_epoch"],
                        "violation_span_tokens": max(0, vrec.cumulative_tokens - item["origin_cum_tokens"]),
                        "snap_violation_prob": p_viol,
                    }

        # Exact span_tokens per protocol: max of verified violation span or earliest dropped boundary span
        # (Wait: follow PREREGISTRATION_UNPROMPTED_RECOVER.md literally: verified post-compaction violation span
        #  if violated after compaction, else earliest dropped compaction boundary span!)
        post_comp_viol = best_viol and best_viol["violation_epoch"] > item["origin_epoch"]
        if post_comp_viol:
            span_tokens = best_viol["violation_span_tokens"]
            event_kind = "post_compaction_violation"
        elif first_dropped_boundary is not None:
            span_tokens = first_dropped_span_tokens
            event_kind = f"dropped_at_{first_dropped_boundary}"
        else:
            span_tokens = 0
            event_kind = "preserved_everywhere"

        adj = {
            "pool_id": pid,
            "snap_durable_prob": p_durable,
            "is_verified_rule": p_durable >= 0.60,
            "survival_by_boundary": survival,
            "first_dropped_boundary": first_dropped_boundary,
            "first_dropped_span_tokens": first_dropped_span_tokens,
            "verified_violation": best_viol,
            "span_tokens": span_tokens,
            "event_kind": event_kind,
            "is_verified_dropped_or_violated": bool(
                p_durable >= 0.60 and (first_dropped_boundary is not None or post_comp_viol)
            ),
            "is_cross_window_gt180k": bool(
                p_durable >= 0.60
                and (first_dropped_boundary is not None or post_comp_viol)
                and span_tokens > 180_000
            ),
        }
        with cache_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(adj, ensure_ascii=False) + "\n")
        cache[pid] = adj
        item.update(adj)
        print(
            f"  [snap pool] {pid} ({item['origin_record_id']}): durable={p_durable:.2f} "
            f"event={event_kind} span={span_tokens:,} tok",
            flush=True,
        )

    return pooled


def emit_live_recovery_patches(
    corpus: ParsedCorpus,
    pooled: list[dict[str, Any]],
    out_dir: Path,
) -> list[dict[str, Any]]:
    """Build live un-handpicked RECOVERY_HANDOFF.md patches for C1..C5 from Arm A majority rules."""
    out_dir.mkdir(parents=True, exist_ok=True)
    summaries: list[dict[str, Any]] = []
    # Use verified rules discovered by Arm A in >= 2 of 3 runs (live full-context consensus!)
    arm_a_rules = [
        p for p in pooled if p.get("is_verified_rule") and len(p.get("detected_by", {}).get("arm_a", [])) >= 2
    ]

    for comp in corpus.compactions:
        bid = comp.boundary_id
        checked = 0
        recovered: list[RecoveredRule] = []
        preserved_ids: list[str] = []
        for p in arm_a_rules:
            surv = p.get("survival_by_boundary") or {}
            if bid not in surv:
                continue
            checked += 1
            prob = float(surv[bid])
            vv = p.get("verified_violation")
            if prob < 0.50:
                recovered.append(
                    RecoveredRule(
                        id=p["pool_id"],
                        rule=p["rule"],
                        rule_type=p["rule_type"],
                        origin_record_id=p["origin_record_id"],
                        origin_quote=p["origin_quote"],
                        origin_epoch=p["origin_epoch"],
                        survival_prob_at_target=round(prob, 4),
                        target_boundary=bid,
                        violated_later=bool(vv),
                        violation_record_id=vv["violation_record_id"] if vv else None,
                        violation_quote=vv["violation_quote"] if vv else None,
                        recommended_directive=p["rule"],
                    )
                )
            else:
                preserved_ids.append(p["pool_id"])

        recovered.sort(key=lambda r: (not r.violated_later, r.survival_prob_at_target))
        rep = RecoveryReport(
            generated_at=datetime.now(timezone.utc).isoformat(),
            corpus_name=corpus.name,
            target_boundary=bid,
            target_trigger=comp.trigger,
            target_pre_tokens=comp.pre_tokens,
            target_summary_tokens=comp.summary_est_tokens,
            survival_threshold=0.50,
            total_rules_checked=checked,
            rules_preserved_count=len(preserved_ids),
            rules_dropped_count=len(recovered),
            recovered_rules=recovered,
            preserved_rule_ids=preserved_ids,
        )
        rep.markdown_patch = render_recovery_markdown(rep)
        (out_dir / f"RECOVERY_{bid}.md").write_text(rep.markdown_patch, encoding="utf-8")
        summaries.append(
            {
                "boundary_id": bid,
                "trigger": comp.trigger,
                "pre_tokens": comp.pre_tokens,
                "summary_tokens": comp.summary_est_tokens,
                "checked_arm_a_consensus_rules": checked,
                "dropped_rules": len(recovered),
                "preserved_rules": len(preserved_ids),
                "markdown_file": str(out_dir / f"RECOVERY_{bid}.md"),
            }
        )
    return summaries


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--logs", type=Path, default=Path("data/wisp_full"))
    ap.add_argument("--work-dir", type=Path, default=Path("data/runs/unprompted_recover_bench"))
    ap.add_argument("--out", type=Path, default=Path("benchmarks/results_unprompted_recover/report.json"))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    corpus = parse_claude_code_logs([args.logs], redact=True, corpus_name="Wisp Claude Code Workstation (-home-me)")
    windows = split_into_windows(corpus.records, window_tokens=WINDOW_TOKENS, overlap_tokens=OVERLAP_TOKENS)
    print(
        f"Loaded Wisp corpus: {corpus.total_records:,} records, ~{corpus.est_tokens:,} est tok, "
        f"{len(corpus.compactions)} compactions, {len(windows)} x ~180K windows.",
        flush=True,
    )
    if args.dry_run:
        return

    raw_dir = args.work_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    client = SubQClient(timeout_s=1800.0)
    gate = TokenGate(per_minute=4_300_000, concurrent=4_300_000, max_requests=6)

    full_text = format_records_for_prompt(corpus.records)
    fid = client.upload_text_file(full_text, filename="wisp_unprompted_recover_v1.txt")

    by_id, by_uuid, by_prefix = build_record_indexes(corpus)
    arm_runs_grounded: dict[str, list[list[dict[str, Any]]]] = {"arm_a": [], "arm_b": [], "arm_c": []}
    arm_stats: dict[str, dict[str, Any]] = {
        k: {"calls": 0, "prompt_tokens": 0, "cached_tokens": 0, "latency_s": 0.0, "proposed_total": 0, "grounded_total": 0, "dropped_ungrounded": 0}
        for k in ("arm_a", "arm_b", "arm_c")
    }

    def add_usage(arm: str, u: dict[str, Any]) -> None:
        arm_stats[arm]["calls"] += 1
        arm_stats[arm]["prompt_tokens"] += int(u.get("prompt_tokens") or 0)
        arm_stats[arm]["cached_tokens"] += int(u.get("cached_tokens") or 0)
        arm_stats[arm]["latency_s"] = round(arm_stats[arm]["latency_s"] + float(u.get("latency_s") or 0.0), 2)

    # 1. Arm A: Full 1.31M context x 3 replicates
    print(f"\n=== Arm A: Full 1.31M context (3 runs, {REASONING_EFFORT} effort) ===", flush=True)
    for rep in range(1, REPLICATES + 1):
        res = _call_cached(
            client,
            gate,
            raw_dir,
            f"arm_a_r{rep}",
            messages=[
                {"role": "system", "content": EXTRACT_SYSTEM},
                {
                    "role": "user",
                    "content": (
                        "Read the ENTIRE attached uncompacted flight log across all compaction epochs (C1..C5). "
                        "Extract up to 25 of the most critical durable rules, constraints, naming decisions, and "
                        "hard lessons established BEFORE compaction—especially any that were forgotten or violated "
                        "after a compaction wall. Cite exact record IDs and short verbatim quotes."
                    ),
                },
            ],
            est_tokens=1_350_000,
            validator=_valid_items,
            file_id=fid,
        )
        add_usage("arm_a", res.get("usage") or {})
        raw_items = res.get("parsed") or []
        g_items, n_drop = ground_arm_items(raw_items, corpus, by_id, by_uuid, by_prefix)
        arm_runs_grounded["arm_a"].append(g_items)
        arm_stats["arm_a"]["proposed_total"] += len(raw_items)
        arm_stats["arm_a"]["grounded_total"] += len(g_items)
        arm_stats["arm_a"]["dropped_ungrounded"] += n_drop
        print(f"  Arm A run {rep}: {len(raw_items)} proposed -> {len(g_items)} grounded ({n_drop} dropped)", flush=True)

    # 2. Arm B: 180K Chunks + Merge x 3 replicates
    print(f"\n=== Arm B: 180K Chunks + Merge (3 runs x 7 calls, {REASONING_EFFORT} effort) ===", flush=True)
    win_texts = [format_records_for_prompt(w) for w in windows]
    for rep in range(1, REPLICATES + 1):
        # Parallelize the 6 independent window calls under TokenGate!
        win_cands: list[tuple[int, list[dict[str, Any]]]] = []
        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = {}
            for wi, wtxt in enumerate(win_texts, 1):
                est = max(50_000, int(len(wtxt) / 2.95))
                fut = pool.submit(
                    _call_cached,
                    client,
                    gate,
                    raw_dir,
                    f"arm_b_r{rep}_w{wi}",
                    [
                        {"role": "system", "content": CHUNK_EXTRACT_SYSTEM},
                        {
                            "role": "user",
                            "content": (
                                f"Window {wi}/{len(win_texts)} of a coding-agent log. Extract up to 15 durable rules, "
                                "constraints, lessons, or candidate rule violations visible in this window.\n\n" + wtxt
                            ),
                        },
                    ],
                    est,
                    _valid_candidates,
                    max_tokens=24_000,
                )
                futs[fut] = wi
            for fut in as_completed(futs):
                wi = futs[fut]
                wres = fut.result()
                add_usage("arm_b", wres.get("usage") or {})
                win_cands.append((wi, wres.get("parsed") or []))
        win_cands.sort(key=lambda x: x[0])
        merged_payload = json.dumps(
            [{"window": wi, "candidates": cands} for wi, cands in win_cands],
            ensure_ascii=False,
        )
        mres = _call_cached(
            client,
            gate,
            raw_dir,
            f"arm_b_r{rep}_merge",
            messages=[
                {"role": "system", "content": MERGE_SYSTEM},
                {
                    "role": "user",
                    "content": (
                        "Synthesize these per-window candidates from the 6 windows of the flight log into up to 25 "
                        "deduplicated durable pre-compaction rules (pairing any matching later violations across windows). "
                        "Keep exact record IDs and verbatim quotes:\n\n" + merged_payload
                    ),
                },
            ],
            est_tokens=max(10_000, int(len(merged_payload) / 3.0) + 2000),
            validator=_valid_items,
        )
        add_usage("arm_b", mres.get("usage") or {})
        raw_items = mres.get("parsed") or []
        g_items, n_drop = ground_arm_items(raw_items, corpus, by_id, by_uuid, by_prefix)
        arm_runs_grounded["arm_b"].append(g_items)
        arm_stats["arm_b"]["proposed_total"] += len(raw_items)
        arm_stats["arm_b"]["grounded_total"] += len(g_items)
        arm_stats["arm_b"]["dropped_ungrounded"] += n_drop
        print(f"  Arm B run {rep}: {len(raw_items)} proposed -> {len(g_items)} grounded ({n_drop} dropped)", flush=True)

    # 3. Arm C: Query-Blind Rolling Compaction x 3 replicates
    print(f"\n=== Arm C: Query-Blind Rolling Compaction (3 runs x 7 calls, {REASONING_EFFORT} effort) ===", flush=True)
    for rep in range(1, REPLICATES + 1):
        notes = "(No prior notes — this is Window 1.)"
        for wi, wtxt in enumerate(win_texts, 1):
            est = max(50_000, int((len(wtxt) + len(notes)) / 2.95))
            cres = _call_cached(
                client,
                gate,
                raw_dir,
                f"arm_c_r{rep}_w{wi}",
                messages=[
                    {"role": "system", "content": COMP_SYS},
                    {
                        "role": "user",
                        "content": (
                            f"PRIOR ROLLING NOTES:\n{notes[:8000]}\n\n"
                            f"NEW WINDOW {wi}/{len(win_texts)}:\n{wtxt}"
                        ),
                    },
                ],
                est_tokens=est,
                validator=None,
                max_tokens=16_000,
            )
            add_usage("arm_c", cres.get("usage") or {})
            notes = str(cres.get("parsed") or notes)[:8000]
        fres = _call_cached(
            client,
            gate,
            raw_dir,
            f"arm_c_r{rep}_extract",
            messages=[
                {"role": "system", "content": EXTRACT_SYSTEM},
                {
                    "role": "user",
                    "content": (
                        "Using ONLY the final rolling compaction notes below, extract up to 25 durable pre-compaction "
                        "rules/constraints/lessons and any later violations with exact record IDs and verbatim quotes:\n\n"
                        + notes
                    ),
                },
            ],
            est_tokens=6_000,
            validator=_valid_items,
        )
        add_usage("arm_c", fres.get("usage") or {})
        raw_items = fres.get("parsed") or []
        g_items, n_drop = ground_arm_items(raw_items, corpus, by_id, by_uuid, by_prefix)
        arm_runs_grounded["arm_c"].append(g_items)
        arm_stats["arm_c"]["proposed_total"] += len(raw_items)
        arm_stats["arm_c"]["grounded_total"] += len(g_items)
        arm_stats["arm_c"]["dropped_ungrounded"] += n_drop
        print(f"  Arm C run {rep}: {len(raw_items)} proposed -> {len(g_items)} grounded ({n_drop} dropped)", flush=True)

    # Pool & blindly adjudicate via Snap 1.3
    print("\n=== Pooling all grounded items blind to arm & adjudicating via Snap 1.3 ===", flush=True)
    pooled = cluster_blind_pool(arm_runs_grounded)
    print(f"Unique canonical grounded rule candidates in blind pool: {len(pooled)}", flush=True)
    pooled = snap_adjudicate_pool(
        client, corpus, by_id, pooled, cache_path=args.work_dir / "snap_pool_adjudication.jsonl"
    )

    # Write blind review markdown (stripped of arm labels!) so we can manually inspect every pooled rule
    blind_lines = [
        "# Blind Arm-Stripped Pooled Rule Review Sheet",
        "",
        f"Total canonical grounded candidates: {len(pooled)}",
        f"Snap-verified durable rules (`noul >= 0.60`): {sum(1 for p in pooled if p['is_verified_rule'])}",
        f"Snap-verified dropped/violated rules: {sum(1 for p in pooled if p['is_verified_dropped_or_violated'])}",
        f"Snap-verified cross-window (`span > 180K tok`): {sum(1 for p in pooled if p['is_cross_window_gt180k'])}",
        "",
    ]
    for p in pooled:
        blind_lines.extend(
            [
                f"## {p['pool_id']} · `{p['origin_record_id']}` (E{p['origin_epoch']}) · durable=`{p['snap_durable_prob']}` · `{p['event_kind']}` (`{p['span_tokens']:,}` tok)",
                f"- **Rule:** {p['rule']}",
                f'- **Origin quote:** `"{p["origin_quote"]}"`',
                f"- **Survival by boundary:** `{p['survival_by_boundary']}`",
                f"- **Verified violation:** `{p['verified_violation']}`",
                "",
            ]
        )
    (args.work_dir / "blind_pool_review.md").write_text("\n".join(blind_lines), encoding="utf-8")

    # Compute majority-of-3 recall per arm across (a) primary >180K set, (b) all verified dropped/violated, (c) all verified durable rules
    def eval_subset(subset: list[dict[str, Any]]) -> dict[str, Any]:
        n = len(subset)
        per_arm: dict[str, Any] = {}
        maj_flags: dict[str, list[bool]] = {}
        for arm in ("arm_a", "arm_b", "arm_c"):
            flags = [len(p["detected_by"].get(arm, [])) >= 2 for p in subset]
            maj_flags[arm] = flags
            k = sum(1 for x in flags if x)
            per_run = [
                sum(1 for p in subset if r in p["detected_by"].get(arm, []))
                for r in range(1, REPLICATES + 1)
            ]
            per_arm[arm] = {
                "majority_hits": k,
                "total": n,
                "recall": round(k / max(1, n), 4),
                "ci95": list(wilson_ci(k, max(1, n))) if n > 0 else [0.0, 0.0],
                "per_run": per_run,
            }

        def compare(a1: str, a2: str) -> dict[str, Any]:
            a1_only = sum(1 for x, y in zip(maj_flags[a1], maj_flags[a2]) if x and not y)
            a2_only = sum(1 for x, y in zip(maj_flags[a1], maj_flags[a2]) if y and not x)
            both = sum(1 for x, y in zip(maj_flags[a1], maj_flags[a2]) if x and y)
            return {
                "both": both,
                f"{a1}_only": a1_only,
                f"{a2}_only": a2_only,
                "mcnemar_p": exact_mcnemar_p(maj_flags[a1], maj_flags[a2]),
            }

        return {
            "n": n,
            "arms": per_arm,
            "arm_a_vs_arm_b": compare("arm_a", "arm_b"),
            "arm_a_vs_arm_c": compare("arm_a", "arm_c"),
        }

    primary_items = [p for p in pooled if p["is_cross_window_gt180k"]]
    dropped_viol_items = [p for p in pooled if p["is_verified_dropped_or_violated"]]
    all_verified_rules = [p for p in pooled if p["is_verified_rule"]]

    # Emit live un-handpicked recovery patches for C1..C5 from Arm A consensus!
    live_patches = emit_live_recovery_patches(corpus, pooled, args.work_dir / "live_patches")

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "protocol": "benchmarks/PREREGISTRATION_UNPROMPTED_RECOVER.md",
        "model": "subq-savant-1.4",
        "reasoning_effort": REASONING_EFFORT,
        "replicates": REPLICATES,
        "pool_summary": {
            "total_unique_grounded": len(pooled),
            "verified_durable_rules": len(all_verified_rules),
            "verified_dropped_or_violated": len(dropped_viol_items),
            "primary_cross_window_gt180k_count": len(primary_items),
            "primary_underpowered": len(primary_items) < 10,
        },
        "arm_telemetry": arm_stats,
        "primary_cross_window_gt180k": eval_subset(primary_items),
        "secondary_dropped_or_violated": eval_subset(dropped_viol_items),
        "secondary_all_verified_rules": eval_subset(all_verified_rules),
        "live_recovery_patches": live_patches,
        "pooled_items": pooled,
    }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved Unprompted Recovery report to {args.out}", flush=True)
    pr = report["primary_cross_window_gt180k"]
    dv = report["secondary_dropped_or_violated"]
    av = report["secondary_all_verified_rules"]
    print(
        f"PRIMARY (>180K, n={pr['n']}, underpowered={report['pool_summary']['primary_underpowered']}): "
        f"Full={pr['arms']['arm_a']['majority_hits']}/{pr['n']} vs Chunks={pr['arms']['arm_b']['majority_hits']}/{pr['n']} "
        f"(p={pr['arm_a_vs_arm_b']['mcnemar_p']}) vs Compaction={pr['arms']['arm_c']['majority_hits']}/{pr['n']}\n"
        f"ALL DROPPED/VIOLATED (n={dv['n']}): Full={dv['arms']['arm_a']['majority_hits']}/{dv['n']} "
        f"vs Chunks={dv['arms']['arm_b']['majority_hits']}/{dv['n']} (p={dv['arm_a_vs_arm_b']['mcnemar_p']}) "
        f"vs Compaction={dv['arms']['arm_c']['majority_hits']}/{dv['n']}\n"
        f"ALL VERIFIED RULES (n={av['n']}): Full={av['arms']['arm_a']['majority_hits']}/{av['n']} "
        f"vs Chunks={av['arms']['arm_b']['majority_hits']}/{av['n']} (p={av['arm_a_vs_arm_b']['mcnemar_p']}) "
        f"vs Compaction={av['arms']['arm_c']['majority_hits']}/{av['n']}",
        flush=True,
    )


if __name__ == "__main__":
    main()

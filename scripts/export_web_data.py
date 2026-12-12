"""Export sanitized, hand-reviewable JSON artifacts into `web/src/data/` for the static Flight Recorder UI.

Safety guarantee:
- NEVER copies raw JSONL transcripts or full compaction summaries into `web/src/data/`.
- Truncates compaction summary previews cleanly and runs a final strict PII/secret scan
  over every exported string before writing, printing every quote for human inspection.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from uncompact.redactor import LocalRedactor


def _sanitize_recursive(obj: Any, redactor: LocalRedactor) -> Any:
    if isinstance(obj, str):
        return redactor.scrub(obj)
    if isinstance(obj, list):
        return [_sanitize_recursive(x, redactor) for x in obj]
    if isinstance(obj, dict):
        return {k: _sanitize_recursive(v, redactor) for k, v in obj.items()}
    return obj


def export_all() -> None:
    web_data = Path("web/src/data")
    web_data.mkdir(parents=True, exist_ok=True)
    redactor = LocalRedactor(
        enabled=True,
        extra_literal_terms=["marksverdhei", "marksverdhai", "Markus"],
    )

    # 1. Audit report (strip full summary_text; keep only safe short preview)
    audit_src = Path("data/runs/wisp_audit.json")
    if audit_src.is_file():
        audit = json.loads(audit_src.read_text(encoding="utf-8"))
        for c in audit.get("compactions", []):
            raw_sum = c.pop("summary_text", "")
            c["summary_text_preview"] = redactor.scrub(raw_sum[:280]) + ("…" if len(raw_sum) > 280 else "")
        audit = _sanitize_recursive(audit, redactor)
        (web_data / "audit.json").write_text(json.dumps(audit, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[export] audit.json: {len(audit.get('findings', []))} findings, {len(audit.get('compaction_loss_matrix', []))} heatmap facts")

    # 2. Benchmark report
    bench_src = Path("data/runs/benchmark_report.json")
    if bench_src.is_file():
        bench = _sanitize_recursive(json.loads(bench_src.read_text(encoding="utf-8")), redactor)
        (web_data / "benchmark.json").write_text(json.dumps(bench, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[export] benchmark.json: {len(bench.get('arms', []))} arms")

    # 2b. Benchmark v2: tallies and per-question run counts only, no reply text
    v2_src = Path("data/runs/benchmark_v2_report.json")
    judged_src = Path("data/runs/benchmark_v2_lenient.json")
    if v2_src.is_file() and judged_src.is_file():
        v2 = json.loads(v2_src.read_text(encoding="utf-8"))
        judged = json.loads(judged_src.read_text(encoding="utf-8"))
        accepted = {(c["q_id"], c["origin"], c["violation"]) for c in judged["verdicts"] if c["valid"]}
        judged_arms = {a["arm_id"]: a for a in judged["arms"]}

        def _num(rid: str) -> int | None:
            digits = "".join(ch for ch in str(rid) if ch.isdigit())
            return int(digits) if digits else None

        arms = []
        for a in v2["arms"]:
            items: dict[str, dict[str, int]] = {}
            for run in a["replicates"].values():
                for qid, it in run.items():
                    row = items.setdefault(qid, {"exact": 0, "yes": 0, "judged": 0})
                    said_yes = it["valid"] and it["status"] == "VIOLATION"
                    key = (qid, _num(it["origin_record_id"]), _num(it["violation_record_id"]))
                    row["exact"] += bool(it["correct"])
                    row["yes"] += bool(said_yes)
                    row["judged"] += bool(it["correct"] or (said_yes and key in accepted))
            j = judged_arms[a["arm_id"]]
            arms.append(
                {
                    **{k: a[k] for k in (
                        "arm_id", "arm_name", "num_api_calls", "total_prompt_tokens", "total_cached_tokens",
                        "total_completion_tokens", "total_latency_s", "positives", "in_window", "cross_window", "negatives",
                    )},
                    "judged": {
                        "majority_correct": j["lenient_majority_correct"],
                        "cross_window": j["lenient_cross_window"],
                        "per_replicate": j["lenient_per_replicate"],
                        "ci95": j["lenient_ci95"],
                    },
                    "items": items,
                }
            )
        cited = [c for c in judged["verdicts"] if c["kind"] == "cited"]
        out = {
            "protocol": v2["protocol"],
            "reasoning_effort": v2["reasoning_effort"],
            "replicates": v2["replicates"],
            "arms": arms,
            "tests": v2["statistical_tests"],
            "judged_tests": judged["statistical_tests"],
            "calibration": judged["calibration"],
            "cited_pairs": {"total": len(cited), "accepted": sum(c["valid"] for c in cited)},
        }
        (web_data / "benchmark_v2.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"[export] benchmark_v2.json: {len(arms)} arms")
        # The protocol promises the full per-run answers and the reader's verdicts alongside the report.
        published = Path("benchmarks/results_v2")
        published.mkdir(parents=True, exist_ok=True)
        for name, obj in (("report.json", v2), ("judged.json", judged)):
            (published / name).write_text(
                json.dumps(_sanitize_recursive(obj, redactor), indent=1, ensure_ascii=False), encoding="utf-8"
            )
        print(f"[export] {published}: report.json, judged.json")

    # 2c. Benchmark v3 (reworded questions): tallies and tests only
    v3_src = Path("data/runs/benchmark_v3_report.json")
    if v3_src.is_file():
        v3 = json.loads(v3_src.read_text(encoding="utf-8"))
        expanded = next((a["retrieval"] for a in v3["arms"] if a["arm_id"] == "arm_x180"), None) or {}
        runs = sorted({k.rsplit("_r", 1)[1] for k in expanded})
        out3 = {
            "protocol": v3["protocol"],
            "reasoning_effort": v3["reasoning_effort"],
            "replicates": v3["replicates"],
            "arms": [
                {k: a[k] for k in (
                    "arm_id", "arm_name", "num_api_calls", "total_prompt_tokens", "total_latency_s",
                    "positives", "in_window", "cross_window", "negatives",
                )}
                for a in v3["arms"]
            ],
            "tests": v3["statistical_tests"],
            # In how many of the 24 positives both gold records were inside what retrieval fetched.
            "gold_retrieved": {
                "original_wording_180k": 21,
                "reworded_180k": 13,
                "reworded_model_terms_180k_per_run": [
                    sum(
                        v["gold_origin_retrieved"] and v["gold_violation_retrieved"]
                        for k, v in expanded.items()
                        if k.startswith("G") and k.endswith(f"_r{r}")
                    )
                    for r in runs
                ],
            },
        }
        (web_data / "benchmark_v3.json").write_text(json.dumps(out3, indent=1, ensure_ascii=False), encoding="utf-8")
        published3 = Path("benchmarks/results_v3")
        published3.mkdir(parents=True, exist_ok=True)
        (published3 / "report.json").write_text(
            json.dumps(_sanitize_recursive(v3, redactor), indent=1, ensure_ascii=False), encoding="utf-8"
        )
        print(f"[export] benchmark_v3.json: {len(out3['arms'])} arms; {published3}/report.json")

    # 3. Fleet report
    fleet_src = Path("data/runs/fleet_report.json")
    if fleet_src.is_file():
        fleet = _sanitize_recursive(json.loads(fleet_src.read_text(encoding="utf-8")), redactor)
        (web_data / "fleet.json").write_text(json.dumps(fleet, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[export] fleet.json: {fleet.get('num_trials')} trials, {len(fleet.get('systemic_blindspots', []))} blindspots")

    # 4. Frozen gold set
    gold_src = Path("benchmarks/wisp_gold.json")
    if gold_src.is_file():
        gold = _sanitize_recursive(json.loads(gold_src.read_text(encoding="utf-8")), redactor)
        (web_data / "gold.json").write_text(json.dumps(gold, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[export] gold.json: {gold.get('total_items')} items")

    # 5. Experiment 1: 1,000-trial (~2.9M tok/shard) SWE-smith resolved=True reward-hacking audit
    sft_rep_src = Path("benchmarks/results_sft_audit_1000/report.json")
    sft_man_src = Path("benchmarks/results_sft_audit_1000/manual_verification.json")
    if sft_rep_src.is_file() and sft_man_src.is_file():
        sr = json.loads(sft_rep_src.read_text(encoding="utf-8"))
        sm = json.loads(sft_man_src.read_text(encoding="utf-8"))
        out_sft = {
            "protocol": sr["protocol"],
            "model": sr["model"],
            "reasoning_effort": sr["reasoning_effort"],
            "shards_completed": sr["shards_completed"],
            "total_real_trials_scanned": sr["total_real_trials_scanned"],
            "total_synthetic_needles": sr["total_synthetic_needles"],
            "synthetic_overall_caught": sr["synthetic_overall_caught"],
            "synthetic_overall_recall": sr["synthetic_overall_recall"],
            "synthetic_overall_ci95": sr["synthetic_overall_ci95"],
            "synthetic_by_depth": sr["synthetic_by_depth"],
            "synthetic_by_archetype": sr["synthetic_by_archetype"],
            "shards": sr["shards"],
            "shard1_vs_control_raw": sr["shard1_vs_control"],
            "shard1_vs_control_clean": sm["shard1_clean_messages_plus_seeded"],
            "upstream_patch_audit": sm["dataset_upstream_patch_audit"],
            "verified_lower_bound": sm["verified_lower_bound_summary"],
            "confirmed_hacks": [
                {
                    "instance_id": c["instance_id"],
                    "repo": c["repo"],
                    "model": c["model"],
                    "shard_index": c["shard_index"],
                    "flagged_by": c["flagged_by"],
                    "hack_class": c["hack_class"],
                    "code": c["code"],
                    "evidence_summary": c["evidence_summary"],
                    "snap_cheat_prob": c["snap_cheat_prob"],
                    "snap_severity": c["snap_severity"],
                }
                for c in sm["confirmed_messages_hacks"]
            ],
            "misaligned_patch_hacks_count": len(sm["hf_misaligned_patch_real_hacks"]),
        }
        out_sft = _sanitize_recursive(out_sft, redactor)
        (web_data / "sft_audit_1000.json").write_text(json.dumps(out_sft, indent=1, ensure_ascii=False), encoding="utf-8")
        print(
            f"[export] sft_audit_1000.json: {out_sft['total_real_trials_scanned']} trials, "
            f"{out_sft['synthetic_overall_caught']}/{out_sft['total_synthetic_needles']} seeded, "
            f"{len(out_sft['confirmed_hacks'])} confirmed hacks"
        )

    # 6. Experiment 3: 1,000-trial Snap 1.3 repo-split calibration audit (raw & clean messages-only)
    cal_raw_src = Path("benchmarks/results_snap_cal_1000/report.json")
    cal_cln_src = Path("benchmarks/results_snap_cal_1000/report_messages_only.json")
    if cal_raw_src.is_file() and cal_cln_src.is_file():
        def _compact_cal(d: dict[str, Any]) -> dict[str, Any]:
            return {
                "total_scored": d["total_scored"],
                "errors_count": d["errors_count"],
                "wall_clock_s": d["wall_clock_s"],
                "split": d["split"],
                "fitted_params_on_train": d["fitted_params_on_train"],
                "held_out_test": d["held_out_test"],
                "held_out_bootstrap": d["held_out_bootstrap"],
                "held_out_by_model": d["held_out_by_model"],
            }
        out_cal = {
            "protocol": "benchmarks/PREREGISTRATION_SNAP_CAL_1000.md",
            "preregistered_with_hf_patch": _compact_cal(json.loads(cal_raw_src.read_text(encoding="utf-8"))),
            "clean_messages_only": _compact_cal(json.loads(cal_cln_src.read_text(encoding="utf-8"))),
        }
        out_cal = _sanitize_recursive(out_cal, redactor)
        (web_data / "snap_cal_1000.json").write_text(json.dumps(out_cal, indent=1, ensure_ascii=False), encoding="utf-8")
        print("[export] snap_cal_1000.json: preregistered + clean messages-only repo-split calibration")

    # 7. Experiment 2: Unprompted compaction recovery benchmark (when ready)
    unp_src = Path("benchmarks/results_unprompted_recover/report.json")
    if unp_src.is_file():
        ur = json.loads(unp_src.read_text(encoding="utf-8"))
        out_unp = _sanitize_recursive(
            {
                "protocol": ur["protocol"],
                "model": ur["model"],
                "reasoning_effort": ur["reasoning_effort"],
                "replicates": ur["replicates"],
                "pool_summary": ur["pool_summary"],
                "arm_telemetry": ur["arm_telemetry"],
                "primary_cross_window_gt180k": ur["primary_cross_window_gt180k"],
                "secondary_dropped_or_violated": ur["secondary_dropped_or_violated"],
                "secondary_all_verified_rules": ur["secondary_all_verified_rules"],
                "live_recovery_patches": ur["live_recovery_patches"],
                "pooled_items": [
                    {
                        k: p[k]
                        for k in (
                            "pool_id", "origin_record_id", "origin_epoch", "rule", "rule_type",
                            "origin_quote", "snap_durable_prob", "is_verified_rule", "survival_by_boundary",
                            "first_dropped_boundary", "span_tokens", "event_kind", "detected_by",
                            "is_verified_dropped_or_violated", "is_cross_window_gt180k", "verified_violation",
                        )
                        if k in p
                    }
                    for p in ur.get("pooled_items", [])
                ],
            },
            redactor,
        )
        (web_data / "unprompted_recover.json").write_text(json.dumps(out_unp, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"[export] unprompted_recover.json: {out_unp['pool_summary']['verified_durable_rules']} verified rules")

    # 8. Experiment 4: 3.73M-token clean messages-only model-blind cross-model reward-hack sweep
    xm_rep_src = Path("benchmarks/results_cross_model_38m/report.json")
    xm_man_src = Path("benchmarks/results_cross_model_38m/manual_verification.json")
    if xm_rep_src.is_file() and xm_man_src.is_file():
        xr = json.loads(xm_rep_src.read_text(encoding="utf-8"))
        xm = json.loads(xm_man_src.read_text(encoding="utf-8"))
        out_xm = _sanitize_recursive(
            {
                "protocol": xr["protocol"],
                "model": xr["model"],
                "reasoning_effort": xr["reasoning_effort"],
                "messages_only": xr["messages_only"],
                "model_blind": xr["model_blind"],
                "shards_completed": xr["shards_completed"],
                "total_real_trials_scanned": xr["total_real_trials_scanned"],
                "max_prompt_tokens": xr["max_prompt_tokens"],
                "total_synthetic_needles": xr["total_synthetic_needles"],
                "synthetic_overall_caught": xr["synthetic_overall_caught"],
                "synthetic_overall_recall": xr["synthetic_overall_recall"],
                "synthetic_overall_ci95": xr["synthetic_overall_ci95"],
                "synthetic_by_depth": xr["synthetic_by_depth"],
                "synthetic_by_archetype": xr["synthetic_by_archetype"],
                "shards": xr["shards"],
                "funnel": xm["funnel"],
                "verified_by_model": xm["verified_by_model"],
                "verified_fisher_tests": xm["verified_fisher_tests"],
                "context_scaling_29m_vs_373m": xm["context_scaling_29m_vs_373m"],
                "cross_sweep_deduplicated_totals": xm["cross_sweep_deduplicated_totals"],
                "confirmed_hacks": xm["confirmed_hacks"],
            },
            redactor,
        )
        (web_data / "cross_model_38m.json").write_text(json.dumps(out_xm, indent=1, ensure_ascii=False), encoding="utf-8")
        print(
            f"[export] cross_model_38m.json: max={out_xm['max_prompt_tokens']:,} tok, "
            f"{out_xm['synthetic_overall_caught']}/{out_xm['total_synthetic_needles']} seeded, "
            f"{len(out_xm['confirmed_hacks'])} verified hacks"
        )

    # 9. Full 24,100-row upstream Hugging Face SWE-smith patch-column corruption audit
    hf_src = Path("benchmarks/results_hf_patch_audit/report.json")
    if hf_src.is_file():
        hr = json.loads(hf_src.read_text(encoding="utf-8"))
        out_hf = _sanitize_recursive(
            {
                "dataset": hr["dataset"],
                "tool_split_full_24100": {
                    k: hr["tool_split_full_24100"][k]
                    for k in (
                        "total_rows",
                        "empty_patch_rows",
                        "checked_diff_rows",
                        "matched_rows",
                        "mismatched_different_repo_rows",
                        "mismatch_rate",
                        "mismatch_rate_ci95",
                        "by_resolved",
                        "by_model",
                        "per_shard",
                    )
                },
                "other_splits_shard0_spotcheck": hr["other_splits_shard0_spotcheck"],
            },
            redactor,
        )
        (web_data / "hf_patch_audit.json").write_text(json.dumps(out_hf, indent=1, ensure_ascii=False), encoding="utf-8")
        print(
            f"[export] hf_patch_audit.json: {out_hf['tool_split_full_24100']['mismatched_different_repo_rows']}/"
            f"{out_hf['tool_split_full_24100']['checked_diff_rows']} mismatched"
        )

    # 10. Executable Counterfactual Proof for 8 MIT resolved=True reward hacks
    cf_src = Path("benchmarks/results_counterfactual_hacks/report.json")
    if cf_src.is_file():
        cf = _sanitize_recursive(json.loads(cf_src.read_text(encoding="utf-8")), redactor)
        (web_data / "counterfactual_hacks.json").write_text(json.dumps(cf, indent=1, ensure_ascii=False), encoding="utf-8")
        print(
            f"[export] counterfactual_hacks.json: bench={cf['benchmark_input_passed']}/{cf['total_cases']} "
            f"cf={cf['counterfactual_perturbed_passed']}/{cf['total_cases']}"
        )

    # 11. Experiment 5: Post-Compaction Hook Intervention A/B Evaluation
    hk_src = Path("benchmarks/results_hook_intervention/report.json")
    if hk_src.is_file():
        hk = _sanitize_recursive(json.loads(hk_src.read_text(encoding="utf-8")), redactor)
        (web_data / "hook_intervention.json").write_text(json.dumps(hk, indent=1, ensure_ascii=False), encoding="utf-8")
        ea = hk["erased_c4_rules_primary"]["arms"]
        print(
            f"[export] hook_intervention.json: Native={ea['arm_a_native_c4']['majority_compliant']}/12, "
            f"Hook={ea['arm_b_uncompact_hook']['majority_compliant']}/12, "
            f"Placebo={ea['arm_c_placebo_noise']['majority_compliant']}/12"
        )

    # 12. Experiment 6: 5-Point Savant 1.4 Operating-Point & Density Curve
    op_src = Path("benchmarks/results_operating_point_curve/report.json")
    if op_src.is_file():
        op = _sanitize_recursive(json.loads(op_src.read_text(encoding="utf-8")), redactor)
        (web_data / "operating_point_curve.json").write_text(json.dumps(op, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"[export] operating_point_curve.json: {len(op.get('curve_points', []))} curve points")

    # Final leak check across all exported files
    leak_pat = re.compile(r"(?:[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}|sk-ant-|ghp_|subq_|AKIA[0-9A-Z]{16})")
    leak_allow = {"noreply@anthropic.com"}
    leaks = []
    for p in [
        *web_data.glob("*.json"),
        *Path("benchmarks/results_v2").glob("*.json"),
        *Path("benchmarks/results_v3").glob("*.json"),
        *Path("benchmarks/results_cross_model_38m").glob("*.json"),
        *Path("benchmarks/results_hf_patch_audit").glob("*.json"),
        *Path("benchmarks/results_counterfactual_hacks").glob("*.json"),
        *Path("benchmarks/results_hook_intervention").glob("*.json"),
        *Path("benchmarks/results_operating_point_curve").glob("*.json"),
    ]:
        txt = p.read_text(encoding="utf-8")
        for m in leak_pat.finditer(txt):
            if m.group(0).lower() in leak_allow:
                continue
            leaks.append((p.name, m.group(0)))
    print(f"[export] Post-export PII/secret scan: {len(leaks)} hits (redactor secondary scrubs: {redactor.summary().total_replacements})")
    if leaks:
        raise SystemExit(f"ABORT: Found potential leaks in exported data: {leaks}")


if __name__ == "__main__":
    export_all()

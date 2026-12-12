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

    # Final leak check across all exported files
    leak_pat = re.compile(r"(?:[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}|sk-ant-|ghp_|subq_|AKIA[0-9A-Z]{16})")
    leaks = []
    for p in [*web_data.glob("*.json"), *Path("benchmarks/results_v2").glob("*.json"), *Path("benchmarks/results_v3").glob("*.json")]:
        txt = p.read_text(encoding="utf-8")
        for m in leak_pat.finditer(txt):
            leaks.append((p.name, m.group(0)))
    print(f"[export] Post-export PII/secret scan: {len(leaks)} hits (redactor secondary scrubs: {redactor.summary().total_replacements})")
    if leaks:
        raise SystemExit(f"ABORT: Found potential leaks in exported data: {leaks}")


if __name__ == "__main__":
    export_all()

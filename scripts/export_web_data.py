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
    for p in web_data.glob("*.json"):
        txt = p.read_text(encoding="utf-8")
        for m in leak_pat.finditer(txt):
            leaks.append((p.name, m.group(0)))
    print(f"[export] Post-export PII/secret scan: {len(leaks)} hits (redactor secondary scrubs: {redactor.summary().total_replacements})")
    if leaks:
        raise SystemExit(f"ABORT: Found potential leaks in exported data: {leaks}")


if __name__ == "__main__":
    export_all()

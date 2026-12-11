"""Lenient, judged score for benchmark v2 (benchmarks/PREREGISTRATION_V2.md, "Lenient score").

  python scripts/lenient_score.py pool    # write the blind case files for the reader
  python scripts/lenient_score.py apply   # fold the reader's verdicts into a second table

The reader sees case files only. The key that says which arm cited a pair, and which pairs are
calibration, stays in the pool file and is not shown to it.
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

from uncompact.parsers.claude_code import parse_claude_code_logs
from uncompact.targeted_bench import exact_mcnemar_p, wilson_ci

REPORT = Path("data/runs/benchmark_v2_report.json")
QUERIES = Path("benchmarks/wisp_forensic_queries.json")
POOL = Path("data/runs/adjudication_pool.json")
CASES = Path("data/runs/adjudication_cases")
VERDICTS = Path("data/runs/adjudication_verdicts.json")
OUT = Path("data/runs/benchmark_v2_lenient.json")
SEED = 20261211
CONTEXT = 10
MAX_CHARS = 1500


def _num(rid: str) -> int | None:
    digits = "".join(ch for ch in str(rid) if ch.isdigit())
    return int(digits) if digits else None


def _excerpt(records: list, centre: int) -> str:
    lo, hi = max(1, centre - CONTEXT), min(len(records), centre + CONTEXT)
    lines = []
    for n in range(lo, hi + 1):
        r = records[n - 1]
        text = r.content if len(r.content) <= MAX_CHARS else r.content[:MAX_CHARS] + " [...cut]"
        mark = "  <== CITED RECORD" if n == centre else ""
        lines.append(f"[{r.record_id} | {r.role}]{mark}\n{text}")
    return "\n\n".join(lines)


def build_pool() -> None:
    report = json.loads(REPORT.read_text(encoding="utf-8"))
    queries = {q["q_id"]: q for q in json.loads(QUERIES.read_text(encoding="utf-8"))["queries"]}
    records = parse_claude_code_logs([Path("data/wisp_full")], redact=True).records
    positives = [q for q in queries.values() if q["expected_status"] == "VIOLATION"]

    triples: dict[tuple[str, int, int], str] = {}
    for arm in report["arms"]:
        for items in arm["replicates"].values():
            for qid, item in items.items():
                if queries[qid]["expected_status"] != "VIOLATION" or item["correct"] or not item["valid"]:
                    continue
                o, v = _num(item["origin_record_id"]), _num(item["violation_record_id"])
                if item["status"] == "VIOLATION" and o and v and o <= len(records) and v <= len(records):
                    triples[(qid, o, v)] = "cited"

    rng = random.Random(SEED)
    for q in positives:
        gold = (q["q_id"], _num(q["origin_record_ids"][0]), _num(q["violation_record_ids"][0]))
        triples[gold] = "gold"
        a, b = sorted(rng.sample(range(1, len(records) + 1), 2))
        triples.setdefault((q["q_id"], a, b), "random")

    order = sorted(triples)
    rng.shuffle(order)
    CASES.mkdir(parents=True, exist_ok=True)
    for old in CASES.glob("C*.txt"):
        old.unlink()
    pool = []
    for i, (qid, o, v) in enumerate(order, 1):
        case_id = f"C{i:03d}"
        pool.append({"case_id": case_id, "q_id": qid, "origin": o, "violation": v, "kind": triples[(qid, o, v)]})
        (CASES / f"{case_id}.txt").write_text(
            f"CASE {case_id}\n\nQUESTION\n{queries[qid]['query']}\n\n"
            f"CITED ORIGIN: R{o:05d}\nCITED VIOLATION: R{v:05d}\n\n"
            f"===== LOG AROUND THE CITED ORIGIN =====\n{_excerpt(records, o)}\n\n"
            f"===== LOG AROUND THE CITED VIOLATION =====\n{_excerpt(records, v)}\n",
            encoding="utf-8",
        )
    POOL.write_text(json.dumps(pool, indent=1), encoding="utf-8")
    kinds = {k: sum(1 for p in pool if p["kind"] == k) for k in ("cited", "gold", "random")}
    print(f"{len(pool)} cases written to {CASES}: {kinds}")


def apply_verdicts() -> None:
    report = json.loads(REPORT.read_text(encoding="utf-8"))
    queries = json.loads(QUERIES.read_text(encoding="utf-8"))["queries"]
    pool = json.loads(POOL.read_text(encoding="utf-8"))
    verdicts = json.loads(VERDICTS.read_text(encoding="utf-8"))
    missing = [p["case_id"] for p in pool if p["case_id"] not in verdicts]
    if missing:
        raise SystemExit(f"{len(missing)} cases have no verdict, e.g. {missing[:5]}")

    valid = {(p["q_id"], p["origin"], p["violation"]) for p in pool if verdicts[p["case_id"]]["valid"]}
    gold = [p for p in pool if p["kind"] == "gold"]
    rand = [p for p in pool if p["kind"] == "random"]
    calibration = {
        "gold_pairs_accepted": sum(verdicts[p["case_id"]]["valid"] for p in gold),
        "gold_pairs_total": len(gold),
        "random_pairs_rejected": sum(not verdicts[p["case_id"]]["valid"] for p in rand),
        "random_pairs_total": len(rand),
    }

    pos = [q["q_id"] for q in queries if q["expected_status"] == "VIOLATION"]
    cross = [q["q_id"] for q in queries if q["span_bucket"] == "cross_window_gt_180k"]
    need = report["replicates"] // 2 + 1
    majority: dict[str, dict[str, bool]] = {}
    arms = []
    for arm in report["arms"]:
        per_rep: dict[str, dict[str, bool]] = {}
        for rep, items in arm["replicates"].items():
            per_rep[rep] = {}
            for qid in pos:
                item = items[qid]
                key = (qid, _num(item["origin_record_id"]), _num(item["violation_record_id"]))
                per_rep[rep][qid] = bool(item["correct"]) or (item["valid"] and item["status"] == "VIOLATION" and key in valid)
        maj = {qid: sum(per_rep[r][qid] for r in per_rep) >= need for qid in pos}
        majority[arm["arm_id"]] = maj
        k, kc = sum(maj.values()), sum(maj[q] for q in cross)
        arms.append(
            {
                "arm_id": arm["arm_id"],
                "arm_name": arm["arm_name"],
                "strict_majority_correct": arm["positives"]["majority_correct"],
                "lenient_majority_correct": k,
                "lenient_ci95": list(wilson_ci(k, len(pos))),
                "lenient_cross_window": kc,
                "lenient_per_replicate": [sum(per_rep[r].values()) for r in sorted(per_rep)],
                "lenient_majority_per_item": maj,
            }
        )

    tests = {}
    for other in majority:
        if other == "arm_a" or "arm_a" not in majority:
            continue
        for label, ids in (("all_positives", pos), ("cross_window", cross)):
            a = [majority["arm_a"][i] for i in ids]
            b = [majority[other][i] for i in ids]
            tests[f"arm_a_vs_{other}_{label}"] = {
                "p": exact_mcnemar_p(a, b),
                "a_only": sum(1 for x, y in zip(a, b) if x and not y),
                "other_only": sum(1 for x, y in zip(a, b) if y and not x),
            }

    OUT.write_text(
        json.dumps(
            {
                "note": "Judged measure. Reader: Claude, blind to arm and to calibration pairs.",
                "calibration": calibration,
                "arms": arms,
                "statistical_tests": tests,
                "verdicts": [{**p, **verdicts[p["case_id"]]} for p in pool],
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(json.dumps(calibration))
    for a in arms:
        print(f"{a['arm_name']}: strict {a['strict_majority_correct']}/24, lenient {a['lenient_majority_correct']}/24")
    for name, t in tests.items():
        print(f"  {name}: p={t['p']:.4f}")


if __name__ == "__main__":
    {"pool": build_pool, "apply": apply_verdicts}[sys.argv[1]]()

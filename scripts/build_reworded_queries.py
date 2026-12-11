"""Reworded question set for benchmark v3 (benchmarks/PREREGISTRATION_V3.md).

  python scripts/build_reworded_queries.py banned   # per question, the words a rewording may not use
  python scripts/build_reworded_queries.py check    # validate the rewordings and write the frozen file

A word of the original question is banned when fewer than 5% of the log's records contain it and it
is not a grammar word, so a rewording keeps only words too common to steer a keyword search. The check also bans any word that
shares its first five letters with a banned one, which stops "publish" coming back as "publisher".
The rewordings are written by a reader that sees the questions and these lists and nothing else.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from uncompact.parsers.claude_code import parse_claude_code_logs
from uncompact.targeted_bench_v2 import QUERY_BOILERPLATE, Bm25Index, retrieve, tokenize

SOURCE = Path("benchmarks/wisp_forensic_queries.json")
BANNED = Path("data/runs/reword_banned.json")
CANDIDATE = Path("data/runs/reword_candidate.json")
OUT = Path("benchmarks/wisp_forensic_queries_reworded.json")
COMMON_SHARE = 0.05
STEM = 5
REQUIRED = ("record_id", "(origin)", "(violation)", "NO_VIOLATION")
# Grammar words carry no topic, so a rewording may keep them however rare they are in tool output.
FUNCTION_WORDS = set(
    """a an the this that these those it its they them their there here he she his her we our you your i
    is are was were be been being am do does did done has have had having will would can could should may might must
    and or but nor so yet if then than as while when where which who whom whose what why how whether
    of in on at to from by with without for into onto over under about above below between through during
    before after again once ever never still already also only just even not no yes any some all each every both
    either neither more most much many few less least other another such same own very too up down out off
    later earlier early late first last next previous now soon until since despite because although though""".split()
)


def _banned_lists() -> dict[str, list[str]]:
    records = parse_claude_code_logs([Path("data/wisp_full")], redact=True).records
    doc_freq: dict[str, int] = {}
    for r in records:
        for t in set(tokenize(r.content)):
            doc_freq[t] = doc_freq.get(t, 0) + 1
    floor = COMMON_SHARE * len(records)
    out: dict[str, list[str]] = {}
    for q in json.loads(SOURCE.read_text(encoding="utf-8"))["queries"]:
        words = {t for t in tokenize(q["query"]) if t not in QUERY_BOILERPLATE}
        out[q["q_id"]] = sorted(t for t in words if t not in FUNCTION_WORDS and doc_freq.get(t, 0) < floor)
    return out


def write_banned() -> None:
    banned = _banned_lists()
    queries = json.loads(SOURCE.read_text(encoding="utf-8"))["queries"]
    BANNED.parent.mkdir(parents=True, exist_ok=True)
    BANNED.write_text(
        json.dumps([{"q_id": q["q_id"], "question": q["query"], "banned": banned[q["q_id"]]} for q in queries], indent=1),
        encoding="utf-8",
    )
    print(f"{len(queries)} questions, {sum(len(v) for v in banned.values())} banned words -> {BANNED}")


def violations(text: str, banned: list[str]) -> list[str]:
    stems = {b[:STEM] for b in banned if len(b) >= STEM}
    bad = []
    for t in tokenize(text):
        if t in QUERY_BOILERPLATE:
            continue
        if t in banned or (len(t) >= STEM and t[:STEM] in stems):
            bad.append(t)
    return sorted(set(bad))


def check() -> None:
    banned = _banned_lists()
    source = json.loads(SOURCE.read_text(encoding="utf-8"))
    candidate: dict[str, str] = json.loads(CANDIDATE.read_text(encoding="utf-8"))
    problems: dict[str, list[str]] = {}
    for q in source["queries"]:
        text = candidate.get(q["q_id"], "")
        issues = [f"uses banned word '{w}'" for w in violations(text, banned[q["q_id"]])]
        issues += [f"missing '{r}'" for r in REQUIRED if r not in text]
        if issues:
            problems[q["q_id"]] = issues
    if problems:
        print(json.dumps(problems, indent=1))
        raise SystemExit(f"{len(problems)} rewordings fail the check")

    queries = [{**q, "query": candidate[q["q_id"]], "original_query": q["query"]} for q in source["queries"]]
    OUT.write_text(
        json.dumps(
            {
                "benchmark_name": "Wisp forensic benchmark, reworded questions (v3)",
                "disclosure": (
                    "The 32 questions of wisp_forensic_queries.json, reworded so that no distinctive word of the "
                    "original is reused. Gold record IDs, expected answers and order are unchanged."
                ),
                "queries": queries,
            },
            indent=1,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # How much harder the rewording makes a keyword search, measured with no model call.
    records = parse_claude_code_logs([Path("data/wisp_full")], redact=True).records
    index = Bm25Index(records)
    pos = {r.record_id: i for i, r in enumerate(records)}

    def both_ends(key: str, budget: int) -> int:
        n = 0
        for q in queries:
            if q["expected_status"] != "VIOLATION":
                continue
            got = set(retrieve(records, index, q[key], budget))
            held = lambda ids: any(pos[g] in got for g in ids)
            n += held(q["origin_record_ids"]) and held(q["violation_record_ids"])
        return n

    print(f"wrote {OUT}")
    for budget in (180_000, 32_000):
        print(
            f"both gold ends inside the retrieved {budget // 1000}K: "
            f"original {both_ends('original_query', budget)}/24, reworded {both_ends('query', budget)}/24"
        )


if __name__ == "__main__":
    {"banned": write_banned, "check": check}[sys.argv[1]]()

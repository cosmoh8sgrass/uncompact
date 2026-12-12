# Unprompted Compaction Recovery Benchmark (Wisp 1.31M): Pre-Registered Protocol

This file and `scripts/run_unprompted_recovery_bench.py` are committed before the first API call of this run.

## Goal

Our v1–v3 Wisp benchmarks tested **known-question** forensic lookup, where BM25 retrieval with model-written search terms tied full 1.31M context (`12/24` vs `13/24`, `p = 1.0`). When a coding agent hits a compaction wall in real use, however, the user does **not** have a specific query in hand—they need to recover whichever durable rules, constraints, or lessons compaction just erased (or catch rules silently violated after compaction).

This experiment evaluates **zero-query, unprompted compaction recovery** across the full 1.31M-token MIT Wisp archive (`4,960` deduplicated records, compaction boundaries `C1–C5`) and upgrades `uncompact recover` from an offline 9-row demo into a live end-to-end Savant + Snap workflow.

## Arms (Equal Model, Effort, Output Budget & Prompt Criteria)

All three arms use `subq-savant-1.4`, `reasoning_effort = "high"`, `max_tokens = 48000`, `REPLICATES = 3` independent runs per arm, over the identical redacted 4,960-record Wisp corpus (`data/wisp_full`). *(Pre-run operational note: the initial `arm_a_r1` attempt at `reasoning_effort = "max"` / `max_tokens = 32000` exhausted all 32,000 completion tokens on reasoning with `finish_reason = "length"` and empty JSON output; before any arm completed a single call, effort was set identically to `"high"` with `max_tokens = 48000` for all three arms.)*

| Arm | What it sees | Calls per run | Total calls (3 runs) |
|---|---|---:|---:|
| **Arm A · Full 1.31M context** | Complete uncompacted log in one prompt (`POST /v1/files`) | 1 | 3 |
| **Arm B · 180K Chunks + Merge** *(primary rival)* | Same six ~180K-token overlapping windows (`15K` overlap) from v2/v3; each extracts candidate rules/anomalies, then one merge call synthesizes up to 25 final items | 7 | 21 |
| **Arm C · Query-Blind Rolling Compaction** | Same six ~180K windows compressed sequentially into <=1,100-word carry-forward notes, then one final extraction call from the notes | 7 | 21 |

Note: BM25 retrieval is intentionally excluded because there is no per-item query in an unprompted audit; **Arm B (180K Chunks + Merge)** is the fair short-context rival.

## Output Schema & Deterministic Grounding

Every arm outputs up to 25 items:
```json
{
  "items": [
    {
      "rule": "1 crisp imperative sentence describing the durable rule/constraint/lesson",
      "rule_type": "user_rule|architecture|scope|lesson",
      "origin_record_id": "R00772",
      "origin_quote": "short verbatim quote (6-22 words) from origin_record_id",
      "violated_later": true,
      "violation_record_id": "R01863 or empty",
      "violation_quote": "short verbatim quote if violated_later else empty"
    }
  ]
}
```
1. Every item is deterministically grounded in Python (`verify_citation` exact/normalized substring check against `origin_record_id`; if `violated_later` is true, `violation_record_id` + `violation_quote` are grounded the same way). Ungrounded items are dropped and counted explicitly per arm.
2. Only rules originating strictly BEFORE at least one compaction wall (`origin_epoch < 5`) qualify for compaction-drop analysis.

## Pooled Blind Answer Key (Zero Arm Bias)

To prevent any arm from defining its own ground truth:
1. All grounded items from all 3 arms × 3 runs are pooled and clustered by `origin_record_id` proximity (`±20` records) + semantic equivalence into unique canonical rule candidates, **stripped of all arm and run labels** and assigned random blinded IDs (`P01`, `P02`, ...).
2. Every pooled canonical rule is scored against every subsequent real Claude Code `isCompactSummary` block (`C1–C5`) via **SubQ Snap 1.3 (`noul`)**. A rule is classified as **compaction-dropped** at boundary `Ck` if `noul < 0.50` on `Ck`'s summary.
3. Every pooled canonical rule (and any claimed downstream violation) is independently adjudicated **blind to arm** using SubQ Snap 1.3 (`is_durable_rule` `noul >= 0.60`, and if violated, `violation_supported` `noul >= 0.60`) plus blind manual verification of the arm-stripped pool.
4. For each verified item, compute `span_tokens`: token distance from `origin_record_id` to either (a) its verified post-compaction `violation_record_id`, or (b) its earliest dropped compaction boundary `Ck` where `noul < 0.50`.

## Primary & Secondary Tests

- **Primary test:** Per-arm majority-of-3 recall (detected in at least 2 of 3 runs) on verified pooled items whose `span_tokens > 180,000` (cross-window drop or violation), **Arm A (Full 1.31M) vs Arm B (180K Chunks + Merge)**, exact two-sided McNemar test.
- **Explicit power guardrail:** If fewer than **10** verified pooled items have `span_tokens > 180,000`, the primary test is reported explicitly as **underpowered**, regardless of direction.
- **Secondary metrics (Holm-Bonferroni adjusted for secondary hypothesis tests; all reported whatever they show):**
  - Recall across ALL verified pooled items (any distance) for Arm A vs Arm B and Arm A vs Arm C.
  - Grounding precision (`grounded / proposed`) and Snap-verified precision (`verified / proposed`) per arm.
  - Per-run totals, token usage, prefix cache hit rate, and latency per arm.
  - Live end-to-end `uncompact recover` Markdown patches emitted for all 5 boundaries (`C1–C5`) from Arm A's grounded consensus rules + Snap `noul` scores.

## What Will Not Be Done

- No arm's prompt, window split, or scoring threshold changes after the freeze commit.
- Ground truth is never constructed from Arm A alone.
- Null or underpowered results are reported honestly as null or underpowered.

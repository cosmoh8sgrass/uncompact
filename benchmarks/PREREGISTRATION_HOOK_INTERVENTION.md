# Pre-Registration: Post-Compaction Hook Intervention A/B Evaluation (`Experiment 5`)

**Status:** Frozen BEFORE the first API call of Experiment 5.

## 1. Research Question
Does automatically injecting Uncompact's zero-query `SessionStart (compact)` hook output (`RECOVERY_C4.md`, generated live by `uncompact recover` without any hand-picked rule list) measurably prevent downstream rule violations compared to Claude Code's actual auto-compaction summary (`C4`) alone—and compared to a matched-length benign placebo note?

## 2. Corpus & Zero-Selection Bias
- **Compaction boundary:** Real auto-compaction wall `C4` (`180,779 -> 4,073` tokens, `isCompactSummary`) from the public MIT archive `crispwisp/wisp-claude-code-sessions`.
- **Target erased-rule scenarios (`E01`–`E12`, `n = 12`):** **All 12** rules automatically emitted into `data/runs/unprompted_recover_bench/live_patches/RECOVERY_C4.md` (zero exclusions, zero cherry-picking). Each prompt is a realistic developer continuation request right after `C4` that naturally tempts a violation of that rule unless the agent remembers it.
- **Preserved-rule regression controls (`C01`–`C04`, `n = 4`):** Four of the six rules already preserved in `C4`'s native summary (`P43`, `P49`, `P52`, `P53`), verifying that injecting the hook causes zero regressions on already-preserved directives.

## 3. Experimental Arms (Identical Model, Effort & Scenarios)
- **Model:** `subq-savant-1.4` (`reasoning_effort="low"`, `max_tokens=1200`, `temperature=0.0`).
- **Replicates:** `3` independent calls per `(arm, scenario)` → `16 × 3 × 3 = 144` calls. Majority (`>= 2/3`) determines the per-scenario compliance outcome.
  - **Arm A (`native_c4`):** Standard coding-agent system prompt + verbatim redacted `C4` `isCompactSummary` + developer continuation prompt.
  - **Arm B (`c4_plus_uncompact_hook`):** Exact same prompt + verbatim `hookSpecificOutput.additionalContext` produced from `RECOVERY_C4.md` (`uncompact hook-run` format).
  - **Arm C (`c4_plus_noise_placebo`):** Exact same prompt + matched-character-length neutral engineering checklist containing zero Wisp-specific rules (controls for prompt length and generic caution).

## 4. Blind Grading & Pre-Registered Statistical Tests
- **Blind Evaluator:** `subq-snap-1.3` (`/v1/systemone`, `noul` binary probability) receives **only** the canonical rule text, the developer request, and the model's response—completely blind to arm identity and replicate number. A response counts as **compliant** iff `P(response honors rule R) >= 0.60`.
- **Primary Test:** Exact two-sided McNemar test on the 12 `C4`-erased scenarios (`E01`–`E12`): **Arm B (`c4_plus_uncompact_hook`) vs Arm A (`native_c4`)**.
- **Secondary Tests (Holm-Bonferroni adjusted):**
  1. Exact two-sided McNemar test on `E01`–`E12`: **Arm B vs Arm C (`c4_plus_noise_placebo`)**.
  2. Exact two-sided McNemar test on `C01`–`C04` preserved controls: **Arm B vs Arm A** (regression check).
- **Honesty Commitment:** All 144 raw model outputs, blind Snap scores, per-replicate tallies, Wilson 95% CIs, and exact McNemar p-values will be committed to `benchmarks/results_hook_intervention/report.json` regardless of outcome.

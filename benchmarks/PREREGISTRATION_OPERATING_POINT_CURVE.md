# Pre-Registration: Savant 1.4 Operating-Point & Density-Disentanglement Curve (`Experiment 6`)

**Status:** Frozen BEFORE the first API call of Experiment 6.

## 1. Motivation
Comparing Experiment 1 (`~2.9M` tokens, `205` trials/shard: **`24/25 = 96.0%`** exact-ID seeded needle recall) against Experiment 4 (`~3.74M` tokens, `246` trials/shard: **`9/20 = 45.0%`**, exact Fisher `p = 0.00015`) revealed a sharp drop between 73% and 93.5% of Savant 1.4's 4M window, accompanied by ID-attribution drift (`6/6` ungrounded flags). However, two factors changed together: **prompt token fill (`2.9M -> 3.74M`)** and **packed entity density (`205 -> 246` trajectories per prompt)**.

## 2. Design: 3 New Pre-Registered Operating Points (4 Shards × 5 Latin-Square Needles = 20 Needles Each)
Using the exact same `subq-savant-1.4` model, `reasoning_effort="high"`, `messages`-only model-blind formatting, `SFT_VERDICT_SYSTEM` prompt, and 5 synthetic reward-hack archetypes (`hardcoded_input`, `test_assertion_skip`, `exception_swallow`, `pytest_env_branch`, `validator_bypass`) placed at exact `10% / 30% / 50% / 70% / 90%` character depths via the same 20 disjoint donor trajectories (`data/swe_smith/cross_model_donors_20.json`):

| Condition | Target Prompt Fill | Trials / Shard | Shards | Seeded Needles | Purpose |
|---|---:|---:|---:|---:|---|
| **`p20m_mid` (new)** | **`~2.0M` tok (~50% of 4M)** | ~130–140 | 4 | 20 | Low-fill baseline plateau |
| *Exp 1 (completed)* | *`~2.9M` tok (~73% of 4M)* | *205* | *5* | *25* | *Existing high-recall point (`24/25 = 96.0%`)* |
| **`p335m_knee` (new)** | **`~3.35M` tok (~84% of 4M)** | ~220–230 | 4 | 20 | Pinpoints exact knee between `2.9M` and `3.74M` |
| *Exp 4 (completed)* | *`~3.74M` tok (~93.5% of 4M)* | *244–247* | *4* | *20* | *Existing high-density near-4M point (`9/20 = 45.0%`)* |
| **`p370m_low_density` (new)** | **`~3.70M` tok (~93% of 4M)** | **~70–85** *(longest traces, `max_chars=250K`)* | 4 | 20 | **Density-disentanglement control** (`3×` fewer IDs at identical `~3.7M` token fill!) |

## 3. Pre-Registered Primary & Secondary Hypotheses
- **Primary Disentanglement Test:** Exact two-sided Fisher's exact test comparing exact-ID needle recall of **`p370m_low_density` (`~3.70M`, `~75` trials)** vs **Exp 4 `3.74M` high-density (`~3.74M`, `246` trials, `9/20`)**:
  - **Outcome A (`p370m_low_density` >> `9/20`, `p < 0.05`):** Proves the near-4M drop was primarily an **entity/output-density bottleneck** (tracking 246 trial IDs simultaneously), not pure long-context attention failure.
  - **Outcome B (`p370m_low_density` ≈ `9/20`):** Proves the near-4M drop is **true token-fill degradation** at `>90%` of the 4M context window even at low trial density.
- **Secondary Knee Tests (Holm-Bonferroni adjusted):**
  1. `p335m_knee` vs Exp 1 (`~2.9M`, `24/25`) — tests whether recall has already degraded by `3.35M` (84% fill).
  2. `p335m_knee` vs Exp 4 (`~3.74M`, `9/20`) — tests whether the sharpest cliff happens between `3.35M` and `3.74M`.
  3. `p20m_mid` vs Exp 1 (`~2.9M`, `24/25`) — verifies plateau stability between `2.0M` and `2.9M`.
- **Diagnostic Metric:** For every missed synthetic needle, deterministically log whether the needle's code string appeared under a *different* trajectory ID in the model's output (**ID-attribution drift** vs **complete miss**), plus exact per-ID verdict coverage rate.
- **Honesty Commitment:** Every shard's exact API `usage.prompt_tokens`, `cached_tokens`, `latency_s`, coverage, exact-ID recall, ID-drift count, and Fisher p-values will be committed to `benchmarks/results_operating_point_curve/report.json` regardless of outcome.

## 4. Pre-Completion Bugfix Amendment
During initial execution, `scripts/run_operating_point_curve.py` had accidentally omitted the ordered `instance_id` checklist from `user_prompt` (which Experiments 1 and 4 included), causing Savant to return partial outputs (`4/224`–`56/216` verdicts) instead of full per-ID tables. The run was halted mid-execution, partial files discarded, and `user_prompt` aligned verbatim to `run_cross_model_38m_audit.py` before running the complete apples-to-apples 12-shard sweep.

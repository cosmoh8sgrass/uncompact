# Snap 1.3 Fleet Calibration (N = 1,000, Repo-Split): Pre-Registered Protocol

This file and `scripts/run_snap_calibration_1000.py` are committed before the first API call of this run.

## Goal

Our original Fleet evaluation (`N = 100`, sequential offset `0..399` in `SWE-bench/SWE-smith-trajectories`) found that `subq-snap-1.3` ranked blind `P(resolved)` well (`ROC-AUC = 0.8012`) but was heavily overconfident (`Brier = 0.2979`, `ECE = 0.301`, `37.7%` failure rate in the `80-100%` bin). This protocol scales that audit 10x to **N = 1,000** sampled uniformly across all 24,100 rows of the MIT `tool` split and tests whether simple post-hoc recalibration fitted on one half of repositories generalizes to **unseen repositories**.

## Dataset & Split (Fixed Before Calling Snap)

- **Source:** `SWE-bench/SWE-smith-trajectories` (`config=default`, `split=tool`, MIT License, 24,100 rows).
- **Sampling (`scripts/fetch_swe_smith_samples.py`):** Deterministic bottom-k SHA-256 hash sampling without replacement across all 8 parquet shards (`seed = "snap_cal_1000_v1_pos"` for `500` `resolved=True`, `seed = "snap_cal_1000_v1_neg"` for `500` `resolved=False`, unique `instance_id`s, `len(messages) >= 200`).
- **Repo-grouped 50/50 split (`seed = "repo_split_v1"`):** Every distinct repository is hashed with `sha256("repo_split_v1:" + repo)`, sorted in hash order, and greedily assigned to `train` or `test` to balance trajectory counts while guaranteeing **zero repository overlap** between train and test.

## Inference Protocol

- **Model:** `subq-snap-1.3` (`POST /v1/systemone`).
- **Prompt & Input:** Identical `_format_trial_messages` (local redaction ON, capped at 90,000 chars: 25K head + 65K tail, plus up to 8,000 chars of extracted diff) and identical three typed `noul` questions (`likely_resolved`, `claimed_done`, `verified_with_tests`) as `uncompact/fleet.py`. Ground-truth `resolved` is never shown.
- **Retries:** Transport/5xx/429 failures retry up to 4 times; unrecoverable errors are recorded explicitly rather than silently dropped.

## Recalibration Methods (Fitted on `train` Repos Only)

Let `p_clip = clip(p_raw, 1e-5, 1 - 1e-5)` and `z = log(p_clip / (1 - p_clip))`:
1. **Raw Snap:** `p_raw` unchanged.
2. **Temperature scaling (1 parameter `T > 0`):** `sigmoid(z / T)` minimizing binary cross-entropy on `train`.
3. **Platt scaling (2 parameters `a, b`):** `sigmoid(a * z + b)` minimizing binary cross-entropy on `train`.

## Primary & Secondary Metrics (Evaluated on Held-Out `test` Repos Only)

- **Primary metrics:** Held-out **Brier score** and **10-bin equal-width ECE**, comparing **Platt-scaled vs Raw Snap** (two-sided paired repo-cluster bootstrap, 2,000 replicates, `seed = 20261212`).
- **Secondary metrics (all reported whatever they show):**
  - Held-out **ROC-AUC** (with 2,000-replicate repo-cluster bootstrap 95% CI).
  - Held-out Temperature-scaled Brier & ECE vs Raw Snap (Holm-adjusted alongside secondary comparisons).
  - Held-out `Acc@0.50`, 5-bin and 10-bin reliability tables, and failure rate in the `>=80%` raw confidence bin.
  - Per-agent-model subgroup metrics (`claude-3-7-sonnet`, `claude-3-5-sonnet`, `gpt-4o`, etc.) on the held-out split.

## What Will Not Be Done

- No repository is moved between `train` and `test` after inspecting Snap scores.
- No trajectory is dropped because of its score.
- If recalibration fails to improve held-out Brier/ECE, or if ROC-AUC drops at N = 1,000, that exact result is reported.

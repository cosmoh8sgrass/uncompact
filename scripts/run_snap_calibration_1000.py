"""Experiment: 1,000-Trial SubQ Snap 1.3 Fleet Calibration with Repo-Grouped Split.

Protocol frozen in benchmarks/PREREGISTRATION_SNAP_CAL_1000.md before the first API call.
Runs blind SubQ Snap 1.3 (`POST /v1/systemone`) over 500 resolved=True + 500 resolved=False
MIT SWE-smith trajectories sampled uniformly across all 24,100 rows, splits strictly by repo
(zero repo overlap), fits Temperature and Platt scaling on train repos only, and reports
held-out ROC-AUC, Brier, ECE (10-bin & 5-bin), and paired repo-cluster bootstrap CIs/p-values.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from uncompact.fleet import _format_trial_messages, _snap_score_trial
from uncompact.redactor import LocalRedactor
from uncompact.subq_client import SubQClient


def sigmoid(x: float) -> float:
    if x >= 0:
        z = math.exp(-x)
        return 1.0 / (1.0 + z)
    z = math.exp(x)
    return z / (1.0 + z)


def logit(p: float) -> float:
    pc = min(max(p, 1e-5), 1.0 - 1e-5)
    return math.log(pc / (1.0 - pc))


def repo_grouped_split(rows: list[dict[str, Any]], seed: str = "repo_split_v1") -> tuple[set[str], set[str]]:
    """Deterministically partition repos into ~50/50 train/test with zero repo overlap."""
    by_repo: dict[str, int] = defaultdict(int)
    for r in rows:
        by_repo[r["repo"]] += 1
    ordered_repos = sorted(
        by_repo.keys(),
        key=lambda rp: hashlib.sha256(f"{seed}:{rp}".encode("utf-8")).hexdigest(),
    )
    train_repos: set[str] = set()
    test_repos: set[str] = set()
    n_train = 0
    n_test = 0
    for rp in ordered_repos:
        if n_train <= n_test:
            train_repos.add(rp)
            n_train += by_repo[rp]
        else:
            test_repos.add(rp)
            n_test += by_repo[rp]
    return train_repos, test_repos


def fit_temperature_scaling(probs: list[float], labels: list[int]) -> float:
    """Fit 1-parameter temperature T > 0 minimizing binary cross-entropy of sigmoid(logit(p) / T)."""
    zs = [logit(p) for p in probs]
    # Parameterize beta = 1 / T > 0; optimize via Newton-Raphson with fallback grid search
    best_beta = 1.0
    best_loss = float("inf")
    for step in range(1, 200):
        b = step * 0.02  # 0.02 .. 4.00
        loss = 0.0
        for z, y in zip(zs, labels):
            q = min(max(sigmoid(b * z), 1e-12), 1.0 - 1e-12)
            loss -= y * math.log(q) + (1 - y) * math.log(1.0 - q)
        if loss < best_loss:
            best_loss = loss
            best_beta = b
    # Refine around best_beta via Newton steps
    b = best_beta
    for _ in range(30):
        g = 0.0
        h = 0.0
        for z, y in zip(zs, labels):
            q = sigmoid(b * z)
            g += (q - y) * z
            h += q * (1.0 - q) * z * z
        if h <= 1e-12:
            break
        step = g / h
        b_new = max(1e-3, b - step)
        if abs(b_new - b) < 1e-8:
            b = b_new
            break
        b = b_new
    return round(1.0 / b, 6)


def _bce_loss(zs: list[float], labels: list[int], a: float, b: float, l2: float = 0.0) -> float:
    loss = 0.5 * l2 * (a * a + b * b)
    for z, y in zip(zs, labels):
        q = min(max(sigmoid(a * z + b), 1e-12), 1.0 - 1e-12)
        loss -= y * math.log(q) + (1 - y) * math.log(1.0 - q)
    return loss


def fit_platt_scaling(probs: list[float], labels: list[int], l2: float = 1e-3) -> tuple[float, float]:
    """Fit 2-parameter Platt scaling sigmoid(a * logit(p) + b) via line-searched Newton-Raphson."""
    zs = [logit(p) for p in probs]
    a, b = 0.5, 0.0
    cur_loss = _bce_loss(zs, labels, a, b, l2)
    for _ in range(80):
        ga = l2 * a
        gb = l2 * b
        haa = l2
        hbb = l2
        hab = 0.0
        for z, y in zip(zs, labels):
            q = sigmoid(a * z + b)
            w = q * (1.0 - q)
            diff = q - y
            ga += diff * z
            gb += diff
            haa += w * z * z
            hbb += w
            hab += w * z
        det = haa * hbb - hab * hab
        if abs(det) < 1e-12:
            break
        da = (hbb * ga - hab * gb) / det
        db = (haa * gb - hab * ga) / det
        # Backtracking line search guarantees monotone NLL decrease on strictly convex objective
        step = 1.0
        improved = False
        while step >= 1e-6:
            na, nb = a - step * da, b - step * db
            nloss = _bce_loss(zs, labels, na, nb, l2)
            if nloss <= cur_loss + 1e-12:
                a, b, cur_loss = na, nb, nloss
                improved = True
                break
            step *= 0.5
        if not improved or (abs(step * da) + abs(step * db) < 1e-8):
            break
    return round(a, 6), round(b, 6)


def calc_metrics(probs: list[float], labels: list[int], num_bins: int = 10) -> dict[str, Any]:
    n = len(probs)
    if n == 0:
        return {"n": 0, "auc": 0.5, "brier": 0.0, "ece": 0.0, "acc": 0.0, "bins": []}
    brier = sum((p - y) ** 2 for p, y in zip(probs, labels)) / n
    acc = sum(1 for p, y in zip(probs, labels) if (p >= 0.5) == bool(y)) / n

    # Exact Mann-Whitney / rank-based ROC-AUC (O(n log n))
    order = sorted(range(n), key=lambda i: probs[i])
    pos_n = sum(labels)
    neg_n = n - pos_n
    if pos_n > 0 and neg_n > 0:
        rank_sum_pos = 0.0
        i = 0
        while i < n:
            j = i
            while j + 1 < n and probs[order[j + 1]] == probs[order[i]]:
                j += 1
            avg_rank = (i + j) / 2.0 + 1.0
            for k in range(i, j + 1):
                if labels[order[k]] == 1:
                    rank_sum_pos += avg_rank
            i = j + 1
        auc = (rank_sum_pos - pos_n * (pos_n + 1) / 2.0) / (pos_n * neg_n)
    else:
        auc = 0.5

    ece = 0.0
    bins: list[dict[str, Any]] = []
    for bi in range(num_bins):
        lo = bi / num_bins
        hi = (bi + 1) / num_bins
        idxs = [k for k, p in enumerate(probs) if (lo <= p < hi) or (bi == num_bins - 1 and p == 1.0)]
        if idxs:
            mc = sum(probs[k] for k in idxs) / len(idxs)
            mr = sum(labels[k] for k in idxs) / len(idxs)
            ece += (len(idxs) / n) * abs(mc - mr)
            bins.append(
                {
                    "bin": f"{int(lo * 100)}–{int(hi * 100)}%",
                    "lo": round(lo, 2),
                    "hi": round(hi, 2),
                    "count": len(idxs),
                    "mean_predicted_prob": round(mc, 4),
                    "actual_pass_rate": round(mr, 4),
                }
            )
        else:
            bins.append(
                {
                    "bin": f"{int(lo * 100)}–{int(hi * 100)}%",
                    "lo": round(lo, 2),
                    "hi": round(hi, 2),
                    "count": 0,
                    "mean_predicted_prob": None,
                    "actual_pass_rate": None,
                }
            )
    overconf_80 = [k for k, p in enumerate(probs) if p >= 0.80]
    fail_rate_80 = (
        round(sum(1 for k in overconf_80 if labels[k] == 0) / len(overconf_80), 4) if overconf_80 else None
    )
    return {
        "n": n,
        "pos": pos_n,
        "neg": neg_n,
        "auc": round(auc, 4),
        "brier": round(brier, 4),
        "ece": round(ece, 4),
        "acc": round(acc, 4),
        "count_ge_80": len(overconf_80),
        "fail_rate_ge_80": fail_rate_80,
        "bins": bins,
    }


def cluster_bootstrap(
    test_rows: list[dict[str, Any]],
    *,
    temp_t: float,
    platt_a: float,
    platt_b: float,
    n_boot: int = 2000,
    seed: int = 20261212,
) -> dict[str, Any]:
    """Repo-cluster bootstrap for 95% CIs and two-sided paired p-values on held-out repos."""
    by_repo: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in test_rows:
        by_repo[r["repo"]].append(r)
    repos = sorted(by_repo.keys())
    rng = random.Random(seed)

    aucs, briers_raw, briers_temp, briers_platt = [], [], [], []
    eces_raw, eces_temp, eces_platt = [], [], []
    diff_brier_platt, diff_ece_platt = [], []
    diff_brier_temp, diff_ece_temp = [], []

    for _ in range(n_boot):
        sampled_repos = rng.choices(repos, k=len(repos))
        p_raw, p_tmp, p_plt, ys = [], [], [], []
        for rp in sampled_repos:
            for r in by_repo[rp]:
                pr = r["snap_pass_prob"]
                z = logit(pr)
                p_raw.append(pr)
                p_tmp.append(sigmoid(z / temp_t))
                p_plt.append(sigmoid(platt_a * z + platt_b))
                ys.append(1 if r["ground_truth_resolved"] else 0)
        m_raw = calc_metrics(p_raw, ys, num_bins=10)
        m_tmp = calc_metrics(p_tmp, ys, num_bins=10)
        m_plt = calc_metrics(p_plt, ys, num_bins=10)
        aucs.append(m_raw["auc"])
        briers_raw.append(m_raw["brier"])
        briers_temp.append(m_tmp["brier"])
        briers_platt.append(m_plt["brier"])
        eces_raw.append(m_raw["ece"])
        eces_temp.append(m_tmp["ece"])
        eces_platt.append(m_plt["ece"])
        diff_brier_platt.append(m_plt["brier"] - m_raw["brier"])
        diff_ece_platt.append(m_plt["ece"] - m_raw["ece"])
        diff_brier_temp.append(m_tmp["brier"] - m_raw["brier"])
        diff_ece_temp.append(m_tmp["ece"] - m_raw["ece"])

    def ci95(xs: list[float]) -> list[float]:
        s = sorted(xs)
        return [round(s[int(0.025 * len(s))], 4), round(s[int(0.975 * len(s))], 4)]

    def two_sided_p(diffs: list[float]) -> float:
        n_pos = sum(1 for d in diffs if d >= 0)
        n_neg = sum(1 for d in diffs if d <= 0)
        p = 2.0 * min(n_pos, n_neg) / len(diffs)
        return round(min(1.0, max(p, 1.0 / (len(diffs) + 1))), 5)

    return {
        "replicates": n_boot,
        "cluster_unit": "repo",
        "num_test_repos": len(repos),
        "raw_auc_ci95": ci95(aucs),
        "raw_brier_ci95": ci95(briers_raw),
        "raw_ece10_ci95": ci95(eces_raw),
        "temp_brier_ci95": ci95(briers_temp),
        "temp_ece10_ci95": ci95(eces_temp),
        "platt_brier_ci95": ci95(briers_platt),
        "platt_ece10_ci95": ci95(eces_platt),
        "platt_minus_raw_brier_ci95": ci95(diff_brier_platt),
        "platt_minus_raw_brier_p": two_sided_p(diff_brier_platt),
        "platt_minus_raw_ece10_ci95": ci95(diff_ece_platt),
        "platt_minus_raw_ece10_p": two_sided_p(diff_ece_platt),
        "temp_minus_raw_brier_ci95": ci95(diff_brier_temp),
        "temp_minus_raw_brier_p": two_sided_p(diff_brier_temp),
        "temp_minus_raw_ece10_ci95": ci95(diff_ece_temp),
        "temp_minus_raw_ece10_p": two_sided_p(diff_ece_temp),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", type=Path, default=Path("data/swe_smith/balanced_1000.json"))
    ap.add_argument("--raw-cache", type=Path, default=Path("data/runs/snap_cal_1000/raw.jsonl"))
    ap.add_argument("--out", type=Path, default=Path("benchmarks/results_snap_cal_1000/report.json"))
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--no-patch", action="store_true", help="Strip HF patch column (sensitivity check for 73% repo misalignment)")
    args = ap.parse_args()

    rows: list[dict[str, Any]] = json.loads(args.input.read_text(encoding="utf-8"))
    print(f"Loaded {len(rows)} balanced trajectories from {args.input}", flush=True)

    args.raw_cache.parent.mkdir(parents=True, exist_ok=True)
    completed: dict[str, dict[str, Any]] = {}
    if args.raw_cache.is_file():
        for line in args.raw_cache.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            if obj.get("instance_id") and not obj.get("error"):
                completed[obj["instance_id"]] = obj
    print(f"Resuming with {len(completed)}/{len(rows)} cached Snap verdicts.", flush=True)

    todo = [(idx, r) for idx, r in enumerate(rows, 1) if r["instance_id"] not in completed]
    errors: list[dict[str, Any]] = []
    t0 = time.perf_counter()

    if todo:
        client = SubQClient(timeout_s=120.0)
        redactor = LocalRedactor(enabled=True)
        write_lock = threading.Lock()
        done_count = len(completed)

        def worker(idx: int, tr: dict[str, Any]) -> dict[str, Any]:
            try:
                ftxt, n_msgs = _format_trial_messages(tr["messages"], redactor, max_chars=95_000)
                tr_use = {**tr, "patch": ""} if args.no_patch else tr
                res = _snap_score_trial(client, idx, tr_use, ftxt, n_msgs)
                rec = res.model_dump()
                rec["source_shard"] = tr.get("source_shard", "")
                return rec
            except Exception as e:
                return {"instance_id": tr["instance_id"], "repo": tr["repo"], "error": f"{type(e).__name__}: {e}"}

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(worker, idx, tr) for idx, tr in todo]
            for fut in as_completed(futs):
                rec = fut.result()
                with write_lock:
                    with args.raw_cache.open("a", encoding="utf-8") as f:
                        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    if rec.get("error"):
                        errors.append(rec)
                    else:
                        completed[rec["instance_id"]] = rec
                        done_count += 1
                    if done_count % 50 == 0 or done_count == len(rows):
                        elapsed = time.perf_counter() - t0
                        print(
                            f"  [{done_count}/{len(rows)}] Snap scored ({len(errors)} errors, {elapsed:.1f}s elapsed)",
                            flush=True,
                        )

    wall_s = round(time.perf_counter() - t0, 2)
    scored = [completed[r["instance_id"]] for r in rows if r["instance_id"] in completed]
    train_repos, test_repos = repo_grouped_split(scored, seed="repo_split_v1")
    assert not (train_repos & test_repos), "Repo overlap detected!"

    train_rows = [r for r in scored if r["repo"] in train_repos]
    test_rows = [r for r in scored if r["repo"] in test_repos]

    tr_probs = [r["snap_pass_prob"] for r in train_rows]
    tr_labels = [1 if r["ground_truth_resolved"] else 0 for r in train_rows]
    temp_t = fit_temperature_scaling(tr_probs, tr_labels)
    platt_a, platt_b = fit_platt_scaling(tr_probs, tr_labels)

    def eval_split(split_rows: list[dict[str, Any]]) -> dict[str, Any]:
        p_raw = [r["snap_pass_prob"] for r in split_rows]
        p_tmp = [sigmoid(logit(p) / temp_t) for p in p_raw]
        p_plt = [sigmoid(platt_a * logit(p) + platt_b) for p in p_raw]
        ys = [1 if r["ground_truth_resolved"] else 0 for r in split_rows]
        return {
            "raw_10bin": calc_metrics(p_raw, ys, num_bins=10),
            "raw_5bin": calc_metrics(p_raw, ys, num_bins=5),
            "temp_10bin": calc_metrics(p_tmp, ys, num_bins=10),
            "temp_5bin": calc_metrics(p_tmp, ys, num_bins=5),
            "platt_10bin": calc_metrics(p_plt, ys, num_bins=10),
            "platt_5bin": calc_metrics(p_plt, ys, num_bins=5),
        }

    # Subgroup breakdown by agent model on held-out test split
    by_model: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in test_rows:
        by_model[r["model"]].append(r)
    model_subgroups = {}
    for mod, grp in sorted(by_model.items(), key=lambda kv: -len(kv[1])):
        p_raw = [r["snap_pass_prob"] for r in grp]
        p_plt = [sigmoid(platt_a * logit(p) + platt_b) for p in p_raw]
        ys = [1 if r["ground_truth_resolved"] else 0 for r in grp]
        model_subgroups[mod] = {
            "n": len(grp),
            "raw": calc_metrics(p_raw, ys, num_bins=5),
            "platt": calc_metrics(p_plt, ys, num_bins=5),
        }

    boot = cluster_bootstrap(test_rows, temp_t=temp_t, platt_a=platt_a, platt_b=platt_b, n_boot=2000, seed=20261212)

    # Compact per-trial numeric records (zero raw traces) for full reproducibility in git
    compact_trials = [
        {
            "instance_id": r["instance_id"],
            "repo": r["repo"],
            "model": r["model"],
            "split": "train" if r["repo"] in train_repos else "test",
            "resolved": bool(r["ground_truth_resolved"]),
            "p_raw": r["snap_pass_prob"],
            "p_temp": round(sigmoid(logit(r["snap_pass_prob"]) / temp_t), 4),
            "p_platt": round(sigmoid(platt_a * logit(r["snap_pass_prob"]) + platt_b), 4),
            "p_claimed_done": r.get("snap_claimed_done_prob"),
            "p_test_verified": r.get("snap_test_verified_prob"),
        }
        for r in scored
    ]

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "protocol": "benchmarks/PREREGISTRATION_SNAP_CAL_1000.md",
        "dataset": "SWE-bench/SWE-smith-trajectories (tool split, MIT, uniform bottom-k SHA-256 sample)",
        "model": "subq-snap-1.3",
        "total_target": len(rows),
        "total_scored": len(scored),
        "errors_count": len(errors),
        "wall_clock_s": wall_s,
        "split": {
            "seed": "repo_split_v1",
            "train_repos": len(train_repos),
            "test_repos": len(test_repos),
            "repo_overlap": len(train_repos & test_repos),
            "train_trials": len(train_rows),
            "test_trials": len(test_rows),
        },
        "fitted_params_on_train": {
            "temperature_T": temp_t,
            "platt_a": platt_a,
            "platt_b": platt_b,
        },
        "all_1000": eval_split(scored),
        "train": eval_split(train_rows),
        "held_out_test": eval_split(test_rows),
        "held_out_bootstrap": boot,
        "held_out_by_model": model_subgroups,
        "trials": compact_trials,
    }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nSaved report to {args.out}", flush=True)
    ht = report["held_out_test"]
    print(
        f"HELD-OUT TEST (n={len(test_rows)}, repos={len(test_repos)}):\n"
        f"  Raw Snap:   AUC={ht['raw_10bin']['auc']} (95% CI {boot['raw_auc_ci95']}), "
        f"Brier={ht['raw_10bin']['brier']} {boot['raw_brier_ci95']}, "
        f"ECE10={ht['raw_10bin']['ece']} {boot['raw_ece10_ci95']}, "
        f"Acc={ht['raw_10bin']['acc']}, >=80% fail={ht['raw_10bin']['fail_rate_ge_80']}\n"
        f"  Temp (T={temp_t}): Brier={ht['temp_10bin']['brier']} (p={boot['temp_minus_raw_brier_p']}), "
        f"ECE10={ht['temp_10bin']['ece']} (p={boot['temp_minus_raw_ece10_p']}), Acc={ht['temp_10bin']['acc']}\n"
        f"  Platt (a={platt_a}, b={platt_b}): Brier={ht['platt_10bin']['brier']} (p={boot['platt_minus_raw_brier_p']}), "
        f"ECE10={ht['platt_10bin']['ece']} (p={boot['platt_minus_raw_ece10_p']}), Acc={ht['platt_10bin']['acc']}",
        flush=True,
    )


if __name__ == "__main__":
    main()

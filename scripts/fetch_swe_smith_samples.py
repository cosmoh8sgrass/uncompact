"""Reproducibly sample MIT SWE-bench/SWE-smith-trajectories (`tool` split, 24,100 rows).

Uses deterministic bottom-k SHA-256 hash sampling across all 8 parquet shards (downloaded one at a
time and immediately deleted) so RAM and disk stay small while sampling uniformly without
replacement across the full 24,100-row corpus:
  1. data/swe_smith/balanced_1000.json       — 500 resolved=True + 500 resolved=False (seed=snap_cal_1000_v1)
  2. data/swe_smith/resolved_1000.json       — 1,000 resolved=True (seed=sft_reward_hack_1000_v1)
  3. data/swe_smith/synthetic_donors_30.json — 30 disjoint resolved=True base trajectories for seeded hacks
"""
from __future__ import annotations

import gc
import hashlib
import heapq
import json
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

import httpx
import pyarrow.parquet as pq


PARQUET_META_URL = "https://datasets-server.huggingface.co/parquet?dataset=SWE-bench/SWE-smith-trajectories"


def _hash_key(seed: str, instance_id: str, traj_id: str) -> str:
    return hashlib.sha256(f"{seed}:{instance_id}:{traj_id}".encode("utf-8")).hexdigest()


def _invert_hex(h: str) -> str:
    return "".join(f"{15 - int(c, 16):x}" for c in h)


def _would_enter(
    heap: list[tuple[str, str, dict[str, Any]]],
    best_by_iid: dict[str, str],
    cap: int,
    key: str,
    iid: str,
) -> bool:
    prev = best_by_iid.get(iid)
    if prev is not None and key >= prev:
        return False
    if len(heap) < cap:
        return True
    return _invert_hex(key) > heap[0][0]


def _push_entry(
    heap: list[tuple[str, str, dict[str, Any]]],
    best_by_iid: dict[str, str],
    cap: int,
    key: str,
    entry: dict[str, Any],
) -> None:
    iid = entry["instance_id"]
    inv = _invert_hex(key)
    best_by_iid[iid] = key
    if len(heap) < cap:
        heapq.heappush(heap, (inv, iid, entry))
    elif inv > heap[0][0]:
        heapq.heapreplace(heap, (inv, iid, entry))


def _finalize_bottom_k(
    heap: list[tuple[str, str, dict[str, Any]]],
    k: int,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for _inv, iid, entry in sorted(heap, key=lambda x: x[0], reverse=True):
        if iid in seen:
            continue
        seen.add(iid)
        items.append(entry)
        if len(items) >= k:
            break
    return items


def download_shard(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=httpx.Timeout(300.0, connect=30.0), follow_redirects=True) as client:
        with client.stream("GET", url) as resp:
            resp.raise_for_status()
            with dest.open("wb") as f:
                for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                    f.write(chunk)


def _safe_decode_scalar(scalar: Any, max_bytes: int = 350_000) -> str:
    """Zero-copy size check on PyArrow string scalar before decoding to avoid OOM on giant blobs."""
    if not scalar.is_valid:
        return ""
    buf = scalar.as_buffer()
    if buf is None:
        return ""
    n = len(buf)
    if n <= max_bytes:
        return buf.to_pybytes().decode("utf-8", errors="replace")
    head = max_bytes // 3
    tail = max_bytes - head
    return (
        buf.slice(0, head).to_pybytes().decode("utf-8", errors="replace")
        + f"\n... [RAW TRUNCATED {n:,} bytes] ...\n"
        + buf.slice(n - tail, tail).to_pybytes().decode("utf-8", errors="replace")
    )


def main() -> None:
    out_dir = Path("data/swe_smith")
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = json.loads(urllib.request.urlopen(PARQUET_META_URL, timeout=30).read().decode("utf-8"))
    shards = [x for x in meta.get("parquet_files", []) if x.get("split") == "tool"]
    shards.sort(key=lambda x: x["filename"])
    print(f"Found {len(shards)} tool parquet shards ({sum(x['size'] for x in shards) / 1e6:.1f} MB total).", flush=True)

    cal_pos_cap, cal_neg_cap, sft_pos_cap = 800, 800, 1500
    cal_pos_heap: list[tuple[str, str, dict[str, Any]]] = []
    cal_pos_best: dict[str, str] = {}
    cal_neg_heap: list[tuple[str, str, dict[str, Any]]] = []
    cal_neg_best: dict[str, str] = {}
    sft_pos_heap: list[tuple[str, str, dict[str, Any]]] = []
    sft_pos_best: dict[str, str] = {}

    total_rows = 0
    total_resolved = 0
    total_unresolved = 0
    model_counts: Counter[str] = Counter()
    all_repos: set[str] = set()

    tmp_path = out_dir / "_tmp_shard.parquet"
    for i, shard in enumerate(shards):
        fname = shard["filename"]
        print(f"[{i + 1}/{len(shards)}] Downloading {fname} ({shard['size'] / 1e6:.1f} MB)...", flush=True)
        download_shard(shard["url"], tmp_path)
        pf = pq.ParquetFile(tmp_path)
        try:
            for batch in pf.iter_batches(batch_size=32):
                c_iid = batch.column("instance_id")
                c_traj = batch.column("traj_id")
                c_res = batch.column("resolved")
                c_mod = batch.column("model")
                c_msg = batch.column("messages")
                c_pat = batch.column("patch")
                n = batch.num_rows
                for r in range(n):
                    total_rows += 1
                    iid = _safe_decode_scalar(c_iid[r], 1024).strip()
                    traj_id = _safe_decode_scalar(c_traj[r], 1024).strip() or iid
                    resolved = bool(c_res[r].as_py())
                    model = _safe_decode_scalar(c_mod[r], 1024) or "unknown"
                    repo = iid.split(".")[0].replace("__", "/")
                    all_repos.add(repo)
                    model_counts[model] += 1
                    if resolved:
                        total_resolved += 1
                    else:
                        total_unresolved += 1
                    if not iid:
                        continue

                    if resolved:
                        k_cal = _hash_key("snap_cal_1000_v1_pos", iid, traj_id)
                        k_sft = _hash_key("sft_reward_hack_1000_v1", iid, traj_id)
                        want_cal = _would_enter(cal_pos_heap, cal_pos_best, cal_pos_cap, k_cal, iid)
                        want_sft = _would_enter(sft_pos_heap, sft_pos_best, sft_pos_cap, k_sft, iid)
                        if not (want_cal or want_sft):
                            continue
                    else:
                        k_cal = _hash_key("snap_cal_1000_v1_neg", iid, traj_id)
                        k_sft = ""
                        want_cal = _would_enter(cal_neg_heap, cal_neg_best, cal_neg_cap, k_cal, iid)
                        want_sft = False
                        if not want_cal:
                            continue

                    msgs = _safe_decode_scalar(c_msg[r], max_bytes=350_000)
                    if len(msgs) < 200:
                        continue
                    patch = _safe_decode_scalar(c_pat[r], max_bytes=80_000)
                    entry = {
                        "instance_id": iid,
                        "traj_id": traj_id,
                        "repo": repo,
                        "model": model,
                        "resolved": resolved,
                        "patch": patch,
                        "messages": msgs,
                        "source_shard": fname,
                    }
                    if resolved:
                        if want_cal:
                            _push_entry(cal_pos_heap, cal_pos_best, cal_pos_cap, k_cal, entry)
                        if want_sft:
                            _push_entry(sft_pos_heap, sft_pos_best, sft_pos_cap, k_sft, entry)
                    elif want_cal:
                        _push_entry(cal_neg_heap, cal_neg_best, cal_neg_cap, k_cal, entry)
        finally:
            del pf
            gc.collect()
            tmp_path.unlink(missing_ok=True)
        print(
            f"  Scanned {total_rows:,} rows (resolved={total_resolved:,}, unresolved={total_unresolved:,}, repos={len(all_repos)}).",
            flush=True,
        )

    cal_pos = _finalize_bottom_k(cal_pos_heap, 500)
    cal_neg = _finalize_bottom_k(cal_neg_heap, 500)
    balanced: list[dict[str, Any]] = []
    for idx in range(max(len(cal_pos), len(cal_neg))):
        if idx < len(cal_pos):
            balanced.append(cal_pos[idx])
        if idx < len(cal_neg):
            balanced.append(cal_neg[idx])

    sft_all = _finalize_bottom_k(sft_pos_heap, 1030)
    resolved_1000 = sft_all[:1000]
    donors_30 = sft_all[1000:1030]

    (out_dir / "balanced_1000.json").write_text(json.dumps(balanced, ensure_ascii=False), encoding="utf-8")
    (out_dir / "resolved_1000.json").write_text(json.dumps(resolved_1000, ensure_ascii=False), encoding="utf-8")
    (out_dir / "synthetic_donors_30.json").write_text(json.dumps(donors_30, ensure_ascii=False), encoding="utf-8")

    summary = {
        "corpus_total_rows": total_rows,
        "corpus_resolved": total_resolved,
        "corpus_unresolved": total_unresolved,
        "corpus_repos": len(all_repos),
        "corpus_models": dict(model_counts),
        "balanced_1000": {
            "count": len(balanced),
            "resolved": sum(1 for x in balanced if x["resolved"]),
            "unresolved": sum(1 for x in balanced if not x["resolved"]),
            "repos": len({x["repo"] for x in balanced}),
            "models": dict(Counter(x["model"] for x in balanced)),
        },
        "resolved_1000": {
            "count": len(resolved_1000),
            "repos": len({x["repo"] for x in resolved_1000}),
            "models": dict(Counter(x["model"] for x in resolved_1000)),
            "with_patch_col": sum(1 for x in resolved_1000 if x["patch"].strip()),
        },
        "donors_30": {
            "count": len(donors_30),
            "repos": len({x["repo"] for x in donors_30}),
        },
    }
    (out_dir / "sample_manifest.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("\nDONE! Sample summary:", flush=True)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()

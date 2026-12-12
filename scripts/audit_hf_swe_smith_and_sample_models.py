"""Full 24,100-row Hugging Face `SWE-bench/SWE-smith-trajectories` (`tool` split) patch-alignment audit
+ uniform stratified cross-model `resolved=True` sampler (Claude 3.7 vs Claude 3.5 vs GPT-4o).

Also checks shard 0 of `xml` and `ticks` splits to measure whether the upstream `patch`-column
repository-misalignment bug spans all splits.

Outputs:
  - benchmarks/results_hf_patch_audit/report.json       (reproducible 24,100-row audit, safe to commit)
  - data/swe_smith/cross_model_resolved.json            (500 claude-3-7 + 500 claude-3-5 + all tool gpt-4o)
  - data/swe_smith/cross_model_donors_25.json           (25 disjoint resolved=True synthetic donors)
"""
from __future__ import annotations

import gc
import hashlib
import heapq
import json
import re
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import pyarrow.parquet as pq

from uncompact.targeted_bench import wilson_ci


PARQUET_META_URL = "https://datasets-server.huggingface.co/parquet?dataset=SWE-bench/SWE-smith-trajectories"
DIFF_FILE_RE = re.compile(r"^diff --git a/([^\s]+)", flags=re.M)


def _hash_key(seed: str, instance_id: str, traj_id: str) -> str:
    return hashlib.sha256(f"{seed}:{instance_id}:{traj_id}".encode("utf-8")).hexdigest()


def _inv(h: str) -> str:
    return "".join(f"{15 - int(c, 16):x}" for c in h)


def _safe_decode_scalar(scalar: Any, max_bytes: int = 320_000) -> str:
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


def _safe_head_bytes(scalar: Any, max_bytes: int = 4096) -> str:
    if not scalar.is_valid:
        return ""
    buf = scalar.as_buffer()
    if buf is None:
        return ""
    n = min(len(buf), max_bytes)
    return buf.slice(0, n).to_pybytes().decode("utf-8", errors="replace")


def download_shard(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=httpx.Timeout(300.0, connect=30.0), follow_redirects=True) as client:
        with client.stream("GET", url) as resp:
            resp.raise_for_status()
            with dest.open("wb") as f:
                for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                    f.write(chunk)


def _patch_matches_messages(patch_head: str, msgs_buf_bytes: bytes) -> str:
    """Return 'empty', 'no_diff_header', 'matched', or 'mismatched' using fast byte search."""
    if not patch_head.strip():
        return "empty"
    files = DIFF_FILE_RE.findall(patch_head)
    if not files:
        return "no_diff_header"
    for f in files[:3]:
        fb = f.encode("utf-8", errors="ignore")
        base = f.split("/")[-1].encode("utf-8", errors="ignore")
        if (fb and fb in msgs_buf_bytes) or (len(base) >= 4 and base in msgs_buf_bytes):
            return "matched"
    return "mismatched"


def _would_enter(heap: list[tuple[str, str, dict[str, Any]]], best: dict[str, str], cap: int, key: str, iid: str) -> bool:
    prev = best.get(iid)
    if prev is not None and key >= prev:
        return False
    if len(heap) < cap:
        return True
    return _inv(key) > heap[0][0]


def _push(heap: list[tuple[str, str, dict[str, Any]]], best: dict[str, str], cap: int, key: str, entry: dict[str, Any]) -> None:
    iid = entry["instance_id"]
    best[iid] = key
    inv = _inv(key)
    if len(heap) < cap:
        heapq.heappush(heap, (inv, iid, entry))
    elif inv > heap[0][0]:
        heapq.heapreplace(heap, (inv, iid, entry))


def _finalize(heap: list[tuple[str, str, dict[str, Any]]], k: int) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for _inv_k, iid, entry in sorted(heap, key=lambda x: x[0], reverse=True):
        if iid in seen:
            continue
        seen.add(iid)
        out.append(entry)
        if len(out) >= k:
            break
    return out


def audit_single_shard_only(url: str, tmp_path: Path) -> dict[str, Any]:
    download_shard(url, tmp_path)
    pf = pq.ParquetFile(tmp_path)
    counts: Counter[str] = Counter()
    total = 0
    try:
        for batch in pf.iter_batches(batch_size=64):
            c_msg = batch.column("messages")
            c_pat = batch.column("patch")
            for r in range(batch.num_rows):
                total += 1
                phead = _safe_head_bytes(c_pat[r], 4096)
                if not phead.strip():
                    counts["empty"] += 1
                    continue
                mbuf = c_msg[r].as_buffer()
                mbytes = mbuf.to_pybytes() if mbuf is not None else b""
                counts[_patch_matches_messages(phead, mbytes)] += 1
    finally:
        del pf
        gc.collect()
        tmp_path.unlink(missing_ok=True)
    checked = counts["matched"] + counts["mismatched"]
    return {
        "rows_checked": total,
        "empty_patch": counts["empty"],
        "matched": counts["matched"],
        "mismatched": counts["mismatched"],
        "mismatch_rate": round(counts["mismatched"] / max(1, checked), 4),
    }


def main() -> None:
    out_dir = Path("data/swe_smith")
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = json.loads(urllib.request.urlopen(PARQUET_META_URL, timeout=30).read().decode("utf-8"))
    tool_shards = sorted([x for x in meta.get("parquet_files", []) if x.get("split") == "tool"], key=lambda x: x["filename"])
    xml_shards = sorted([x for x in meta.get("parquet_files", []) if x.get("split") == "xml"], key=lambda x: x["filename"])
    ticks_shards = sorted([x for x in meta.get("parquet_files", []) if x.get("split") == "ticks"], key=lambda x: x["filename"])

    # Heaps for strictly stratified cross-model sampling on `tool` split (resolved=True)
    # 525 claude-3-7 (500 audit + 25 disjoint donors), 500 claude-3-5, ALL tool gpt-4o resolved=True!
    h37: list[tuple[str, str, dict[str, Any]]] = []
    b37: dict[str, str] = {}
    h35: list[tuple[str, str, dict[str, Any]]] = []
    b35: dict[str, str] = {}
    gpt4o_by_iid: dict[str, dict[str, Any]] = {}

    overall_counts: Counter[str] = Counter()
    by_model_counts: dict[str, Counter[str]] = defaultdict(Counter)
    by_resolved_counts: dict[str, Counter[str]] = defaultdict(Counter)
    resolved_by_model: Counter[str] = Counter()
    total_by_model: Counter[str] = Counter()
    per_shard_stats: list[dict[str, Any]] = []
    example_mismatches: list[dict[str, str]] = []

    tmp_path = out_dir / "_tmp_audit.parquet"
    for i, shard in enumerate(tool_shards):
        fname = shard["filename"]
        print(f"[tool {i + 1}/{len(tool_shards)}] Downloading {fname} ({shard['size'] / 1e6:.1f} MB)...", flush=True)
        download_shard(shard["url"], tmp_path)
        pf = pq.ParquetFile(tmp_path)
        s_counts: Counter[str] = Counter()
        s_rows = 0
        try:
            for batch in pf.iter_batches(batch_size=64):
                c_iid = batch.column("instance_id")
                c_traj = batch.column("traj_id")
                c_res = batch.column("resolved")
                c_mod = batch.column("model")
                c_msg = batch.column("messages")
                c_pat = batch.column("patch")
                for r in range(batch.num_rows):
                    s_rows += 1
                    iid = _safe_decode_scalar(c_iid[r], 1024).strip()
                    traj_id = _safe_decode_scalar(c_traj[r], 1024).strip() or iid
                    resolved = bool(c_res[r].as_py())
                    model = _safe_decode_scalar(c_mod[r], 1024) or "unknown"
                    repo = iid.split(".")[0].replace("__", "/")
                    total_by_model[model] += 1
                    if resolved:
                        resolved_by_model[model] += 1

                    # Patch alignment check across ALL 24,100 rows
                    phead = _safe_head_bytes(c_pat[r], 4096)
                    if not phead.strip():
                        status = "empty"
                    else:
                        mbuf = c_msg[r].as_buffer()
                        mbytes = mbuf.to_pybytes() if mbuf is not None else b""
                        status = _patch_matches_messages(phead, mbytes)
                        if status == "mismatched" and len(example_mismatches) < 12:
                            pf0 = DIFF_FILE_RE.findall(phead)[0]
                            example_mismatches.append(
                                {"shard": fname, "instance_id": iid, "row_repo": repo, "patch_file": pf0, "resolved": str(resolved)}
                            )
                    s_counts[status] += 1
                    overall_counts[status] += 1
                    by_model_counts[model][status] += 1
                    by_resolved_counts["resolved" if resolved else "unresolved"][status] += 1

                    if not resolved or not iid:
                        continue

                    # Check if this row enters one of the 3 model cohorts
                    want_37 = want_35 = want_4o = False
                    key = ""
                    if "claude-3-7" in model:
                        key = _hash_key("cross_model_38m_v1_c37", iid, traj_id)
                        want_37 = _would_enter(h37, b37, 750, key, iid)
                    elif "claude-3-5" in model:
                        key = _hash_key("cross_model_38m_v1_c35", iid, traj_id)
                        want_35 = _would_enter(h35, b35, 700, key, iid)
                    elif "gpt-4o" in model:
                        want_4o = iid not in gpt4o_by_iid

                    if not (want_37 or want_35 or want_4o):
                        continue

                    msgs = _safe_decode_scalar(c_msg[r], max_bytes=320_000)
                    if len(msgs) < 200:
                        continue
                    # STRICTLY messages-only: omit HF's corrupted `patch` column cleanly!
                    entry = {
                        "instance_id": iid,
                        "traj_id": traj_id,
                        "repo": repo,
                        "model": model,
                        "resolved": True,
                        "patch": "",
                        "messages": msgs,
                        "source_shard": fname,
                    }
                    if want_37:
                        _push(h37, b37, 750, key, entry)
                    elif want_35:
                        _push(h35, b35, 700, key, entry)
                    elif want_4o:
                        gpt4o_by_iid[iid] = entry
        finally:
            del pf
            gc.collect()
            tmp_path.unlink(missing_ok=True)
        chk = s_counts["matched"] + s_counts["mismatched"]
        per_shard_stats.append(
            {
                "shard": fname,
                "rows": s_rows,
                "empty_patch": s_counts["empty"],
                "matched": s_counts["matched"],
                "mismatched": s_counts["mismatched"],
                "mismatch_rate": round(s_counts["mismatched"] / max(1, chk), 4),
            }
        )
        print(
            f"  {fname}: rows={s_rows}, matched={s_counts['matched']}, mismatched={s_counts['mismatched']} "
            f"({100 * s_counts['mismatched'] / max(1, chk):.1f}%)",
            flush=True,
        )

    # Spot-check shard 0 of xml and ticks splits too!
    print("[xml 0000.parquet] Checking patch alignment...", flush=True)
    xml0 = audit_single_shard_only(xml_shards[0]["url"], tmp_path) if xml_shards else {}
    print("[ticks 0000.parquet] Checking patch alignment...", flush=True)
    ticks0 = audit_single_shard_only(ticks_shards[0]["url"], tmp_path) if ticks_shards else {}

    # Finalize stratified cross-model cohorts
    c37_all = _finalize(h37, 525)
    c37_500 = c37_all[:500]
    donors_25 = c37_all[500:525]
    c35_500 = _finalize(h35, 500)
    # Deterministic order for gpt-4o
    g4o_all = sorted(
        gpt4o_by_iid.values(),
        key=lambda x: _hash_key("cross_model_38m_v1_g4o", x["instance_id"], x["traj_id"]),
    )
    # Remove any instance_id collisions across models so every trajectory ID in the audit is unique
    seen_iids: set[str] = set()
    combined: list[dict[str, Any]] = []
    # Interleave deterministically by model while keeping unique instance_id
    # Assign deterministic cross-model shuffle key so models are uniformly interleaved across shards!
    raw_pool = c37_500 + c35_500 + g4o_all
    raw_pool.sort(key=lambda x: _hash_key("cross_model_interleave_v1", x["instance_id"], x["model"]))
    for entry in raw_pool:
        if entry["instance_id"] in seen_iids:
            continue
        seen_iids.add(entry["instance_id"])
        combined.append(entry)

    # Ensure donors are strictly disjoint from combined
    donors_clean = [d for d in donors_25 if d["instance_id"] not in seen_iids][:20]

    (out_dir / "cross_model_resolved.json").write_text(json.dumps(combined, ensure_ascii=False), encoding="utf-8")
    (out_dir / "cross_model_donors_20.json").write_text(json.dumps(donors_clean, ensure_ascii=False), encoding="utf-8")

    tot_checked = overall_counts["matched"] + overall_counts["mismatched"]
    audit_report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset": "SWE-bench/SWE-smith-trajectories (MIT License)",
        "tool_split_full_24100": {
            "total_rows": sum(overall_counts.values()),
            "empty_patch_rows": overall_counts["empty"],
            "no_diff_header_rows": overall_counts["no_diff_header"],
            "checked_diff_rows": tot_checked,
            "matched_rows": overall_counts["matched"],
            "mismatched_different_repo_rows": overall_counts["mismatched"],
            "mismatch_rate": round(overall_counts["mismatched"] / max(1, tot_checked), 4),
            "mismatch_rate_ci95": list(wilson_ci(overall_counts["mismatched"], max(1, tot_checked))),
            "by_resolved": {
                k: {
                    "matched": v["matched"],
                    "mismatched": v["mismatched"],
                    "mismatch_rate": round(v["mismatched"] / max(1, v["matched"] + v["mismatched"]), 4),
                }
                for k, v in by_resolved_counts.items()
            },
            "by_model": {
                k: {
                    "total_rows": total_by_model[k],
                    "resolved_rows": resolved_by_model[k],
                    "patch_matched": v["matched"],
                    "patch_mismatched": v["mismatched"],
                    "patch_mismatch_rate": round(v["mismatched"] / max(1, v["matched"] + v["mismatched"]), 4),
                }
                for k, v in by_model_counts.items()
            },
            "per_shard": per_shard_stats,
            "example_mismatches": example_mismatches,
        },
        "other_splits_shard0_spotcheck": {
            "xml_0000": xml0,
            "ticks_0000": ticks0,
        },
        "cross_model_sample_manifest": {
            "total_unique_resolved_trials": len(combined),
            "by_model": dict(Counter(x["model"] for x in combined)),
            "distinct_repos": len({x["repo"] for x in combined}),
            "disjoint_synthetic_donors": len(donors_clean),
        },
    }
    rep_path = Path("benchmarks/results_hf_patch_audit/report.json")
    rep_path.parent.mkdir(parents=True, exist_ok=True)
    rep_path.write_text(json.dumps(audit_report, indent=2), encoding="utf-8")
    print("\n=== FULL 24,100-ROW HF PATCH AUDIT & CROSS-MODEL SAMPLE COMPLETE ===", flush=True)
    print(json.dumps(audit_report["tool_split_full_24100"]["mismatch_rate"], indent=2), flush=True)
    print("Other splits spot-check:", json.dumps(audit_report["other_splits_shard0_spotcheck"], indent=2), flush=True)
    print("Cross-model sample:", json.dumps(audit_report["cross_model_sample_manifest"], indent=2), flush=True)


if __name__ == "__main__":
    main()

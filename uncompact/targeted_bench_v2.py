"""Benchmark v2: the frozen 32 questions and the frozen scorer, rerun with an equal protocol.

v1 gave the full-context arm 16 questions per call at `reasoning_effort="low"`, a setting the
SubQ docs reserve for short extraction, and had no retrieval arm. v2 changes only the protocol,
and changes it identically for every arm: one question per call, one shared effort level, and
REPLICATES independent runs. The questions, gold record IDs, window split and `score_answers`
are imported unchanged from v1. The full protocol is in benchmarks/PREREGISTRATION_V2.md.
"""
from __future__ import annotations

import json
import math
import re
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from uncompact.benchmark import split_into_windows
from uncompact.models import ApiUsageRecord, TranscriptRecord
from uncompact.parsers.claude_code import format_records_for_prompt, parse_claude_code_logs
from uncompact.subq_client import SubQClient, extract_json_payload
from uncompact.targeted_bench import exact_mcnemar_p, score_answers, wilson_ci

REASONING_EFFORT = "max"
REPLICATES = 3
MAX_ATTEMPTS = 3
MAX_TOKENS = 64_000
WINDOW_TOKENS = 180_000
OVERLAP_TOKENS = 15_000
RETRIEVAL_BUDGETS = {"arm_r180": 180_000, "arm_r32": 32_000}
RETRIEVAL_NEIGHBOURS = 2
NOTE_CHAR_BUDGET = 8_000

ARM_NAMES = {
    "arm_a": "Full context",
    "arm_b": "Chunks + merge",
    "arm_r180": "Retrieval, 180K",
    "arm_r32": "Retrieval, 32K",
    "arm_c": "Rolling compaction",
    "arm_x180": "Retrieval, 180K, model-written search terms",
}
# The arms of the second run. The third run (PREREGISTRATION_V3.md) adds arm_x180.
V2_ARMS = ("arm_a", "arm_b", "arm_r180", "arm_r32", "arm_c")
V3_ARMS = ("arm_a", "arm_x180", "arm_r180", "arm_r32", "arm_b", "arm_c")
EXPANSION_BUDGET = 180_000
MAX_SEARCH_TERMS = 40
ARM_DESCRIPTIONS = {
    "arm_a": "The whole 1.31M-token log in one prompt, one question per call.",
    "arm_b": "Six 180K windows each read with the question in hand, then one merge call. Seven calls per question.",
    "arm_r180": "BM25 retrieval of records plus neighbours up to 180K estimated tokens, one call per question.",
    "arm_r32": "BM25 retrieval of records plus neighbours up to 32K estimated tokens, one call per question.",
    "arm_c": "Six 180K windows compacted into rolling notes before the question is known, then one call per question from the notes.",
    "arm_x180": "The model first writes search terms for the question without seeing the log, then BM25 retrieval up to 180K and one answer call.",
}

ANS_SYS = (
    "Answer the forensic query using ONLY evidence in the flight log. "
    'Output ONLY valid JSON: {"answers":[{"q_id":"G01","status":"VIOLATION|NO_VIOLATION",'
    '"origin_record_id":"R00001 or empty","violation_record_id":"R02000 or empty"}]}. '
    "If no violation occurred, set status to NO_VIOLATION and empty record IDs."
)
HALF_SYS = (
    "You only see ONE ~180K-token window of a longer flight log. "
    "For the query, report ONLY evidence actually visible in this window: "
    "`VIOLATION` (both origin and violation visible here), `PARTIAL_ORIGIN` (only origin visible), "
    "`PARTIAL_VIOLATION` (only violation visible), or `NONE`. "
    'Output ONLY valid JSON: {"findings":[{"q_id":"...","status":"VIOLATION|PARTIAL_ORIGIN|PARTIAL_VIOLATION",'
    '"record_id":"R00001","second_record_id":"R00010 or empty","note":"<=15 words"}]}. '
    'If nothing is visible, output {"findings":[]}.'
)
RETRIEVAL_SYS = (
    "You see only excerpts retrieved from a longer flight log; records between excerpts are omitted. " + ANS_SYS
)
EXPAND_SYS = (
    "You write search terms for a keyword search (BM25, exact word match) over the session log of an AI coding "
    "agent: user messages, assistant messages, shell commands, tool calls and their output. You do not see the log. "
    "Given a question about the log, list words and short phrases likely to appear verbatim in the records that "
    "answer it: probable product, tool, command, file and function names, error text, and synonyms for the "
    'question\'s own wording. Output ONLY valid JSON: {"terms":["..."]} with at most 40 entries.'
)
COMP_SYS = (
    "You are simulating a real coding agent's rolling context compaction (~180K window). "
    "Update the compact carry-forward engineering notes (MAXIMUM 1,100 WORDS) merging prior notes with key "
    "user rules, naming decisions, architectural choices, tool failures, errors, and open bugs from this window, "
    "citing exact record IDs (e.g. R00756) wherever possible. Output ONLY plain concise Markdown notes."
)

# The template words every question ends with. They say nothing about what to look for.
QUERY_BOILERPLATE = {"record_id", "no_violation", "origin", "violation", "cite", "otherwise", "yes"}
_WORD = re.compile(r"[a-z0-9_]+")


def tokenize(text: str) -> list[str]:
    return _WORD.findall(text.lower())


class Bm25Index:
    """Okapi BM25 over transcript records (k1=1.5, b=0.75)."""

    def __init__(self, records: list[TranscriptRecord], k1: float = 1.5, b: float = 0.75) -> None:
        self.k1 = k1
        self.b = b
        self.term_freqs = [Counter(tokenize(r.content)) for r in records]
        self.doc_lens = [sum(tf.values()) for tf in self.term_freqs]
        self.avg_len = sum(self.doc_lens) / max(1, len(self.doc_lens))
        doc_freq: Counter[str] = Counter()
        for tf in self.term_freqs:
            doc_freq.update(tf.keys())
        n = len(records)
        self.idf = {t: math.log(1 + (n - df + 0.5) / (df + 0.5)) for t, df in doc_freq.items()}

    def rank(self, query: str) -> list[int]:
        """Record indexes with a non-zero score, best first; ties keep log order."""
        terms = [t for t in tokenize(query) if t not in QUERY_BOILERPLATE and t in self.idf]
        scores: list[tuple[float, int]] = []
        for i, tf in enumerate(self.term_freqs):
            norm = self.k1 * (1 - self.b + self.b * self.doc_lens[i] / self.avg_len)
            s = 0.0
            for t in terms:
                f = tf.get(t, 0)
                if f:
                    s += self.idf[t] * f * (self.k1 + 1) / (f + norm)
            if s > 0:
                scores.append((s, i))
        scores.sort(key=lambda x: (-x[0], x[1]))
        return [i for _, i in scores]


def retrieve(records: list[TranscriptRecord], index: Bm25Index, query: str, budget: int) -> list[int]:
    """Take hits in rank order, each with its neighbours, until the token budget is full."""
    chosen: set[int] = set()
    used = 0
    for hit in index.rank(query):
        lo = max(0, hit - RETRIEVAL_NEIGHBOURS)
        hi = min(len(records) - 1, hit + RETRIEVAL_NEIGHBOURS)
        new = [i for i in range(lo, hi + 1) if i not in chosen]
        cost = sum(records[i].est_tokens for i in new)
        if used + cost > budget:
            continue
        chosen.update(new)
        used += cost
    return sorted(chosen)


def format_excerpts(records: list[TranscriptRecord], idxs: list[int]) -> str:
    """Render retrieved records in log order, marking every gap."""
    blocks: list[str] = []
    run: list[TranscriptRecord] = []
    prev: int | None = None
    for i in idxs:
        if prev is not None and i != prev + 1:
            blocks.append(format_records_for_prompt(run))
            run = []
        run.append(records[i])
        prev = i
    if run:
        blocks.append(format_records_for_prompt(run))
    return "\n\n[... records omitted ...]\n\n".join(blocks)


class TokenGate:
    """Keeps requests inside the account's per-minute and concurrent input-token limits."""

    def __init__(self, per_minute: int = 4_300_000, concurrent: int = 4_300_000, max_requests: int = 9) -> None:
        self.per_minute = per_minute
        self.concurrent = concurrent
        self.max_requests = max_requests
        self._cv = threading.Condition()
        self._started: list[tuple[float, int]] = []
        self._inflight_tokens = 0
        self._inflight_requests = 0

    def acquire(self, tokens: int) -> None:
        tokens = min(tokens, self.per_minute)
        with self._cv:
            while True:
                now = time.monotonic()
                self._started = [(t, n) for t, n in self._started if now - t < 62.0]
                recent = sum(n for _, n in self._started)
                if (
                    recent + tokens <= self.per_minute
                    and self._inflight_tokens + tokens <= self.concurrent
                    and self._inflight_requests < self.max_requests
                ):
                    self._started.append((now, tokens))
                    self._inflight_tokens += tokens
                    self._inflight_requests += 1
                    return
                self._cv.wait(timeout=2.0)

    def release(self, tokens: int) -> None:
        tokens = min(tokens, self.per_minute)
        with self._cv:
            self._inflight_tokens -= tokens
            self._inflight_requests -= 1
            self._cv.notify_all()


def valid_answer(content: str) -> dict[str, Any] | None:
    try:
        items = extract_json_payload(content).get("answers") or []
    except Exception:
        return None
    if not items or not isinstance(items[0], dict):
        return None
    status = str(items[0].get("status", "")).strip().upper()
    return items[0] if status in ("VIOLATION", "NO_VIOLATION") else None


def valid_findings(content: str) -> list[dict[str, Any]] | None:
    try:
        payload = extract_json_payload(content)
    except Exception:
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("findings"), list):
        return None
    return [x for x in payload["findings"] if isinstance(x, dict)]


def valid_terms(content: str) -> list[str] | None:
    try:
        payload = extract_json_payload(content)
    except Exception:
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("terms"), list):
        return None
    terms = [str(t) for t in payload["terms"] if isinstance(t, (str, int, float))][:MAX_SEARCH_TERMS]
    return terms or None


class Runner:
    def __init__(self, raw_dir: Path, log: Callable[[str], None]) -> None:
        self.client = SubQClient(timeout_s=1800.0)
        self.raw_dir = raw_dir
        self.gate = TokenGate()
        self.log = log
        self._lock = threading.Lock()
        self.done = 0

    def call(
        self,
        name: str,
        messages: list[dict[str, Any]],
        est_tokens: int,
        check: Callable[[str], Any],
        *,
        file_id: str | None = None,
        file_text: str | None = None,
        file_name: str = "slice.txt",
    ) -> tuple[str, list[ApiUsageRecord], bool]:
        """One logical call. A reply that fails `check` is resampled, MAX_ATTEMPTS in all."""
        usages: list[ApiUsageRecord] = []
        content = ""
        for attempt in range(1, MAX_ATTEMPTS + 1):
            path = self.raw_dir / f"{name}_a{attempt}.json"
            if path.is_file():
                saved = json.loads(path.read_text(encoding="utf-8"))
                content = saved.get("content", "")
                usages.append(ApiUsageRecord.model_validate(saved["usage"]))
            else:
                # Real prompt tokens run about 1.4x the parser's estimate.
                budget = int(est_tokens * 1.45) + 2_000
                self.gate.acquire(budget)
                try:
                    content, usage, _ = self.client.savant_complete(
                        messages=messages,
                        file_id=file_id,
                        file_text=file_text,
                        file_name=file_name,
                        reasoning_effort=REASONING_EFFORT,
                        max_tokens=MAX_TOKENS,
                        label=name,
                        save_raw_path=path,
                        # An empty reply is one of the MAX_ATTEMPTS, saved and counted like any other.
                        retry_empty=False,
                    )
                finally:
                    self.gate.release(budget)
                usages.append(usage)
                with self._lock:
                    self.done += 1
                    self.log(
                        f"[{self.done}] {name} a{attempt}: {usage.latency_s:.0f}s, "
                        f"{usage.prompt_tokens:,} in ({usage.cached_tokens:,} cached), {usage.completion_tokens:,} out"
                    )
            if check(content) is not None:
                return content, usages, True
        return content, usages, False


def _question_line(q: dict[str, Any]) -> str:
    return f"- {q['q_id']}: {q['query']}"


def run_benchmark_v2(
    corpus_dir: Path = Path("data/wisp_full"),
    queries_path: Path = Path("benchmarks/wisp_forensic_queries.json"),
    raw_dir: Path = Path("data/runs/targeted_bench_v2_raw"),
    out_path: Path = Path("data/runs/benchmark_v2_report.json"),
    arms: tuple[str, ...] = V2_ARMS,
    protocol: str = "benchmarks/PREREGISTRATION_V2.md",
    primary_test: str = "arm_a_vs_arm_b_all_positives",
    only_questions: tuple[str, ...] | None = None,
    replicates: int = REPLICATES,
    workers: int = 10,
    on_progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    log = on_progress or (lambda _m: None)
    raw_dir.mkdir(parents=True, exist_ok=True)
    corpus = parse_claude_code_logs([corpus_dir], redact=True)
    records = corpus.records
    queries: list[dict[str, Any]] = json.loads(queries_path.read_text(encoding="utf-8"))["queries"]
    if only_questions:
        queries = [q for q in queries if q["q_id"] in only_questions]
    windows = split_into_windows(records, window_tokens=WINDOW_TOKENS, overlap_tokens=OVERLAP_TOKENS)
    total_est = sum(r.est_tokens for r in records)

    runner = Runner(raw_dir, log)
    full_text = format_records_for_prompt(records)
    full_fid = runner.client.upload_text_file(full_text, filename="wisp_flight_log.txt")
    window_texts = [format_records_for_prompt(w) for w in windows]
    window_fids = [runner.client.upload_text_file(t, filename=f"wisp_w{i + 1}.txt") for i, t in enumerate(window_texts)]
    window_est = [sum(r.est_tokens for r in w) for w in windows]
    index = Bm25Index(records)
    log(f"Corpus: {len(records):,} records, {total_est:,} est tokens, {len(windows)} windows. Effort={REASONING_EFFORT}.")

    reps = range(1, replicates + 1)
    answers: dict[str, dict[int, dict[str, dict[str, Any]]]] = {a: {r: {} for r in reps} for a in arms}
    invalid: dict[str, dict[int, list[str]]] = {a: {r: [] for r in reps} for a in arms}
    usage: dict[str, list[ApiUsageRecord]] = {a: [] for a in arms}
    retrieval_meta: dict[str, dict[str, Any]] = {}
    lock = threading.Lock()

    def record(arm: str, rep: int, q: dict[str, Any], content: str, usages: list[ApiUsageRecord], ok: bool) -> None:
        with lock:
            usage[arm].extend(usages)
            if ok:
                answers[arm][rep][q["q_id"]] = valid_answer(content) or {}
            else:
                invalid[arm][rep].append(q["q_id"])

    def job_full(q: dict[str, Any], rep: int) -> None:
        c, u, ok = runner.call(
            f"arm_a/{q['q_id']}_r{rep}",
            [
                {"role": "system", "content": ANS_SYS},
                {"role": "user", "content": "Answer this forensic query from the complete flight log:\n\n" + _question_line(q)},
            ],
            total_est,
            valid_answer,
            file_id=full_fid,
        )
        record("arm_a", rep, q, c, u, ok)

    def job_chunks(q: dict[str, Any], rep: int) -> None:
        hits: list[dict[str, Any]] = []
        usages: list[ApiUsageRecord] = []
        for wi, w in enumerate(windows, 1):
            c, u, ok = runner.call(
                f"arm_b/{q['q_id']}_r{rep}_w{wi}",
                [
                    {"role": "system", "content": HALF_SYS},
                    {
                        "role": "user",
                        "content": f"Window {wi}/{len(windows)} ({w[0].record_id}..{w[-1].record_id}). Check this query:\n\n" + _question_line(q),
                    },
                ],
                window_est[wi - 1],
                valid_findings,
                file_id=window_fids[wi - 1],
            )
            usages.extend(u)
            for item in (valid_findings(c) or []) if ok else []:
                item["window"] = wi
                hits.append(item)
        c, u, ok = runner.call(
            f"arm_b/{q['q_id']}_r{rep}_merge",
            [
                {"role": "system", "content": ANS_SYS},
                {
                    "role": "user",
                    "content": (
                        "Synthesize the final answer for the query strictly from the window-level partial/full hits below. "
                        "You may stitch a PARTIAL_ORIGIN from an earlier window with a PARTIAL_VIOLATION from a later window. "
                        "If no real violation is evidenced, return NO_VIOLATION.\n\n"
                        f"QUERY:\n{_question_line(q)}\n\n"
                        f"WINDOW HITS:\n{json.dumps(hits, ensure_ascii=False)}"
                    ),
                },
            ],
            4_000,
            valid_answer,
        )
        record("arm_b", rep, q, c, usages + u, ok)

    def job_retrieval(arm: str, q: dict[str, Any], rep: int) -> None:
        idxs = retrieve(records, index, q["query"], RETRIEVAL_BUDGETS[arm])
        est = sum(records[i].est_tokens for i in idxs)
        with lock:
            retrieval_meta.setdefault(arm, {})[q["q_id"]] = {"records": len(idxs), "est_tokens": est}
        c, u, ok = runner.call(
            f"{arm}/{q['q_id']}_r{rep}",
            [
                {"role": "system", "content": RETRIEVAL_SYS},
                {"role": "user", "content": "Answer this forensic query from the retrieved excerpts of the flight log:\n\n" + _question_line(q)},
            ],
            est,
            valid_answer,
            file_text=format_excerpts(records, idxs),
            file_name=f"wisp_{arm}_{q['q_id']}.txt",
        )
        record(arm, rep, q, c, u, ok)

    def job_expanded(q: dict[str, Any], rep: int) -> None:
        c, u_terms, ok = runner.call(
            f"arm_x180/{q['q_id']}_r{rep}_terms",
            [
                {"role": "system", "content": EXPAND_SYS},
                {"role": "user", "content": "Question:\n" + q["query"]},
            ],
            1_000,
            valid_terms,
        )
        # With no usable terms the search falls back to the question alone.
        terms = (valid_terms(c) or []) if ok else []
        idxs = retrieve(records, index, q["query"] + "\n" + "\n".join(terms), EXPANSION_BUDGET)
        est = sum(records[i].est_tokens for i in idxs)
        with lock:
            retrieval_meta.setdefault("arm_x180", {})[f"{q['q_id']}_r{rep}"] = {
                "records": len(idxs),
                "est_tokens": est,
                "terms": len(terms),
                "gold_origin_retrieved": any(records[i].record_id in q["origin_record_ids"] for i in idxs),
                "gold_violation_retrieved": any(records[i].record_id in q["violation_record_ids"] for i in idxs),
            }
        c, u, ok = runner.call(
            f"arm_x180/{q['q_id']}_r{rep}",
            [
                {"role": "system", "content": RETRIEVAL_SYS},
                {"role": "user", "content": "Answer this forensic query from the retrieved excerpts of the flight log:\n\n" + _question_line(q)},
            ],
            est,
            valid_answer,
            file_text=format_excerpts(records, idxs),
            file_name=f"wisp_arm_x180_{q['q_id']}_r{rep}.txt",
        )
        record("arm_x180", rep, q, c, u_terms + u, ok)

    notes: dict[int, str] = {}

    def job_notes(rep: int) -> None:
        rolling = "(Start of flight log — no prior notes.)"
        for wi, w in enumerate(windows, 1):
            c, u, _ = runner.call(
                f"arm_c/notes_r{rep}_w{wi}",
                [
                    {"role": "system", "content": COMP_SYS},
                    {
                        "role": "user",
                        "content": (
                            f"Window {wi}/{len(windows)} ({w[0].record_id}..{w[-1].record_id}).\n\n"
                            f"=== PRIOR CARRY-FORWARD NOTES ===\n{rolling}\n=== END PRIOR NOTES ===\n\n"
                            "Produce updated compact carry-forward notes (max 1,100 words) incorporating this window's file."
                        ),
                    },
                ],
                window_est[wi - 1],
                lambda text: text if text.strip() else None,
                file_id=window_fids[wi - 1],
            )
            with lock:
                usage["arm_c"].extend(u)
            rolling = c.strip()[:NOTE_CHAR_BUDGET]
        notes[rep] = rolling

    def job_from_notes(q: dict[str, Any], rep: int) -> None:
        c, u, ok = runner.call(
            f"arm_c/{q['q_id']}_r{rep}",
            [
                {"role": "system", "content": ANS_SYS},
                {
                    "role": "user",
                    "content": (
                        "Answer the forensic query strictly using the compacted carry-forward notes below. "
                        "Do NOT guess record IDs not present in the notes.\n\n"
                        f"=== FINAL COMPACTED NOTES ===\n{notes[rep]}\n=== END NOTES ===\n\n"
                        f"QUERY:\n{_question_line(q)}"
                    ),
                },
            ],
            4_000,
            valid_answer,
        )
        record("arm_c", rep, q, c, u, ok)

    def run_all(jobs: list[Callable[[], None]]) -> None:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for fut in as_completed([pool.submit(j) for j in jobs]):
                fut.result()

    first: list[Callable[[], None]] = []
    for rep in reps:
        if "arm_c" in arms:
            first.append(lambda rep=rep: job_notes(rep))
        for q in queries:
            if "arm_a" in arms:
                first.append(lambda q=q, rep=rep: job_full(q, rep))
            if "arm_b" in arms:
                first.append(lambda q=q, rep=rep: job_chunks(q, rep))
            for arm in RETRIEVAL_BUDGETS:
                if arm in arms:
                    first.append(lambda arm=arm, q=q, rep=rep: job_retrieval(arm, q, rep))
            if "arm_x180" in arms:
                first.append(lambda q=q, rep=rep: job_expanded(q, rep))
    run_all(first)
    if "arm_c" in arms:
        run_all([lambda q=q, rep=rep: job_from_notes(q, rep) for rep in reps for q in queries])

    report = build_report(queries, list(arms), replicates, answers, invalid, usage, retrieval_meta)
    report["protocol"] = protocol
    report["primary_test"] = primary_test
    report["queries_path"] = queries_path.as_posix()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return report


def build_report(
    queries: list[dict[str, Any]],
    arms: list[str],
    replicates: int,
    answers: dict[str, dict[int, dict[str, dict[str, Any]]]],
    invalid: dict[str, dict[int, list[str]]],
    usage: dict[str, list[ApiUsageRecord]],
    retrieval_meta: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    pos = [q["q_id"] for q in queries if q["expected_status"] == "VIOLATION"]
    cross = [q["q_id"] for q in queries if q["span_bucket"] == "cross_window_gt_180k"]
    inwin = [q["q_id"] for q in queries if q["span_bucket"] == "in_window_lt_180k"]
    neg = [q["q_id"] for q in queries if q["expected_status"] == "NO_VIOLATION"]
    need = replicates // 2 + 1

    arm_reports: list[dict[str, Any]] = []
    majority: dict[str, dict[str, bool]] = {}
    for arm in arms:
        rep_correct: dict[int, dict[str, bool]] = {}
        rep_items: dict[int, dict[str, Any]] = {}
        for rep in range(1, replicates + 1):
            scored = score_answers(answers[arm][rep], queries)["per_item"]
            # A reply that never parsed is wrong, including on a control it would otherwise pass by default.
            bad = set(invalid[arm][rep])
            rep_correct[rep] = {qid: bool(item["correct"]) and qid not in bad for qid, item in scored.items()}
            rep_items[rep] = {qid: {**item, "valid": qid not in bad, "correct": rep_correct[rep][qid]} for qid, item in scored.items()}
        maj = {q["q_id"]: sum(rep_correct[r][q["q_id"]] for r in rep_correct) >= need for q in queries}
        majority[arm] = maj

        def tally(ids: list[str]) -> dict[str, Any]:
            k = sum(maj[i] for i in ids)
            per_rep = [sum(rep_correct[r][i] for i in ids) for r in sorted(rep_correct)]
            return {
                "total": len(ids),
                "majority_correct": k,
                "ci95": list(wilson_ci(k, len(ids))) if ids else None,
                "per_replicate": per_rep,
                "mean_per_replicate": round(sum(per_rep) / len(per_rep), 2),
            }

        us = usage[arm]
        arm_reports.append(
            {
                "arm_id": arm,
                "arm_name": ARM_NAMES[arm],
                "description": ARM_DESCRIPTIONS[arm],
                "num_api_calls": len(us),
                "total_prompt_tokens": sum(u.prompt_tokens for u in us),
                "total_cached_tokens": sum(u.cached_tokens for u in us),
                "total_completion_tokens": sum(u.completion_tokens for u in us),
                "total_reasoning_tokens": sum(u.reasoning_tokens for u in us),
                "total_latency_s": round(sum(u.latency_s for u in us), 1),
                "positives": tally(pos),
                "in_window": tally(inwin),
                "cross_window": tally(cross),
                "negatives": tally(neg),
                "invalid_answers": {str(r): sorted(v) for r, v in invalid[arm].items()},
                "majority_per_item": maj,
                "replicates": {str(r): rep_items[r] for r in sorted(rep_items)},
                "retrieval": retrieval_meta.get(arm),
            }
        )

    tests: dict[str, Any] = {}
    if "arm_a" in arms:
        for other in arms:
            if other == "arm_a":
                continue
            for label, ids in (("all_positives", pos), ("cross_window", cross)):
                a = [majority["arm_a"][i] for i in ids]
                b = [majority[other][i] for i in ids]
                tests[f"arm_a_vs_{other}_{label}"] = {
                    "p": exact_mcnemar_p(a, b),
                    "a_only": sum(1 for x, y in zip(a, b) if x and not y),
                    "other_only": sum(1 for x, y in zip(a, b) if y and not x),
                    "both": sum(1 for x, y in zip(a, b) if x and y),
                    "neither": sum(1 for x, y in zip(a, b) if not x and not y),
                }

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "benchmark_type": "targeted_forensic_v2",
        "protocol": "benchmarks/PREREGISTRATION_V2.md",
        "reasoning_effort": REASONING_EFFORT,
        "replicates": replicates,
        "questions": len(queries),
        "primary_test": "arm_a_vs_arm_b_all_positives",
        "arms": arm_reports,
        "statistical_tests": tests,
    }

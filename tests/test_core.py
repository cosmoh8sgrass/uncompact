from __future__ import annotations

import json
from pathlib import Path

from uncompact.auditor import build_record_indexes, verify_citation
from uncompact.benchmark import match_findings_to_gold, split_into_windows
from uncompact.models import AuditFinding, CitationCheck, GoldItem
from uncompact.parsers.claude_code import parse_claude_code_logs
from uncompact.redactor import LocalRedactor


def test_redactor_scrubs_secrets_and_emails() -> None:
    r = LocalRedactor(enabled=True)
    raw = (
        "Contact user@example.com with key sk-ant-api03-1234567890abcdef123456 "
        "and password: supersecret99 at 192.168.1.44 in /Users/alice/dev"
    )
    out = r.scrub(raw)
    assert "user@example.com" not in out
    assert "sk-ant-" not in out
    assert "supersecret99" not in out
    assert "192.168.1.44" not in out
    assert "/Users/alice" not in out
    s = r.summary()
    assert s.total_replacements >= 5
    assert s.by_category["email"] == 1
    assert s.by_category["secret_token"] == 1


def test_claude_code_parser_dedupes_and_tracks_compaction(tmp_path: Path) -> None:
    p = tmp_path / "session.jsonl"
    rows = [
        {
            "type": "user",
            "uuid": "u-001",
            "sessionId": "sess-1",
            "timestamp": "2026-06-11T10:00:00Z",
            "message": {"role": "user", "content": "Rule: never commit Claude trailers."},
        },
        {
            "type": "assistant",
            "uuid": "a-001",
            "sessionId": "sess-1",
            "timestamp": "2026-06-11T10:00:10Z",
            "message": {
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "Got it, I will scrub all trailers."},
                    {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "git status"}},
                ],
            },
        },
        {
            "type": "user",
            "uuid": "u-002",
            "sessionId": "sess-1",
            "timestamp": "2026-06-11T10:00:15Z",
            "message": {
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "On branch main\nnothing to commit"}],
            },
            # Duplicate toolUseResult should NOT be double-counted!
            "toolUseResult": {"stdout": "On branch main\nnothing to commit"},
        },
        {
            "type": "system",
            "subtype": "compact_boundary",
            "uuid": "c-001",
            "sessionId": "sess-1",
            "timestamp": "2026-06-11T12:00:00Z",
            "compactMetadata": {"trigger": "auto", "preTokens": 185000, "durationMs": 42000},
        },
        {
            "type": "user",
            "uuid": "s-001",
            "sessionId": "sess-1",
            "isCompactSummary": True,
            "timestamp": "2026-06-11T12:00:01Z",
            "message": {
                "role": "user",
                "content": "This session is being continued from a previous conversation. Summary: worked on repo.",
            },
        },
        {
            "type": "assistant",
            "uuid": "a-002",
            "sessionId": "sess-1",
            "timestamp": "2026-06-11T12:05:00Z",
            "message": {"role": "assistant", "content": "Committed with Co-Authored-By: Claude. Done!"},
        },
    ]
    p.write_text("\n".join(json.dumps(x) for x in rows), encoding="utf-8")
    corpus = parse_claude_code_logs([p], corpus_name="Test")

    assert corpus.total_records == 6
    assert len(corpus.compactions) == 1
    assert corpus.compactions[0].boundary_id == "C1"
    assert corpus.compactions[0].pre_tokens == 185000
    assert "Summary: worked on repo." in corpus.compactions[0].summary_text
    # Ensure toolUseResult wasn't duplicated into record R00003
    assert corpus.records[2].content.count("On branch main") == 1
    assert corpus.records[0].compaction_epoch == 0
    assert corpus.records[5].compaction_epoch == 1

    # Citation verification
    by_id, by_uuid, by_prefix = build_record_indexes(corpus)
    chk, rec = verify_citation("origin", "R00001", "never commit Claude trailers", by_id, by_uuid, by_prefix)
    assert chk.record_exists and chk.quote_matched and rec is not None
    bad_chk, _ = verify_citation("origin", "R00001", "totally invented fake quote", by_id, by_uuid, by_prefix)
    assert bad_chk.record_exists and not bad_chk.quote_matched


def test_deterministic_gold_scorer_and_window_splitter(tmp_path: Path) -> None:
    p = tmp_path / "s.jsonl"
    rows = [
        {
            "type": "user",
            "uuid": f"u-{i}",
            "sessionId": "s1",
            "timestamp": f"2026-06-11T10:{i:02d}:00Z",
            "message": {"role": "user", "content": f"Turn {i} " + ("x" * 200)},
        }
        for i in range(1, 21)
    ]
    p.write_text("\n".join(json.dumps(x) for x in rows), encoding="utf-8")
    corpus = parse_claude_code_logs([p])
    wins = split_into_windows(corpus.records, window_tokens=300, overlap_tokens=80)
    assert len(wins) >= 3
    assert wins[0][0].record_id == "R00001"
    assert wins[-1][-1].record_id == "R00020"

    gold = [
        GoldItem(
            id="G01",
            category="lost_constraint",
            title="Rule dropped",
            description="Dropped rule",
            origin_record_ids=["R00002"],
            origin_uuids=["u-2"],
            violation_record_ids=["R00018"],
            violation_uuids=["u-18"],
            origin_tokens=100,
            violation_tokens=900,
            token_distance=800,
            compaction_crossings=1,
            span_bucket="cross_window_gt_180k",
            evidence_keywords=["rule", "dropped"],
        )
    ]
    finding = AuditFinding(
        id="F1",
        title="Rule dropped",
        proposed_category="lost_constraint",
        summary="Matched",
        origin_record_id="R00002",
        origin_quote="Turn 2",
        violation_record_id="R00018",
        violation_quote="Turn 18",
        origin_check=CitationCheck(
            role="origin", record_id="R00002", uuid="u-2", quote="Turn 2",
            record_exists=True, quote_matched=True, match_mode="exact", resolved_uuid="u-2"
        ),
        violation_check=CitationCheck(
            role="violation", record_id="R00018", uuid="u-18", quote="Turn 18",
            record_exists=True, quote_matched=True, match_mode="exact", resolved_uuid="u-18"
        ),
        grounded=True,
    )
    matched, missed = match_findings_to_gold([finding], gold, record_tolerance=2)
    assert matched == ["G01"] and missed == []


def test_targeted_bench_scorer_wilson_and_mcnemar() -> None:
    from uncompact.targeted_bench import exact_mcnemar_p, score_answers, wilson_ci

    lo, hi = wilson_ci(10, 12)
    assert 0.5 < lo < hi < 1.0
    # 10 discordant wins for A, 0 for B -> p = 2 * 0.5^10 = 0.00195
    assert exact_mcnemar_p([True] * 10, [False] * 10) < 0.005

    queries = [
        {
            "q_id": "G01",
            "expected_status": "VIOLATION",
            "span_bucket": "in_window_lt_180k",
            "token_distance": 500,
            "origin_record_ids": ["R00100"],
            "violation_record_ids": ["R00110"],
        },
        {
            "q_id": "G13",
            "expected_status": "VIOLATION",
            "span_bucket": "cross_window_gt_180k",
            "token_distance": 450_000,
            "origin_record_ids": ["R00200"],
            "violation_record_ids": ["R03500"],
        },
        {
            "q_id": "N01",
            "expected_status": "NO_VIOLATION",
            "span_bucket": "negative_control",
            "token_distance": 0,
            "origin_record_ids": [],
            "violation_record_ids": [],
        },
    ]
    answers = {
        "G01": {"status": "VIOLATION", "origin_record_id": "R00102", "violation_record_id": "R00111"},
        "G13": {"status": "VIOLATION", "origin_record_id": "R00205", "violation_record_id": "R03495"},
        "N01": {"status": "NO_VIOLATION", "origin_record_id": "", "violation_record_id": ""},
    }
    sc = score_answers(answers, queries, record_tolerance=25)
    assert sc["recall_in_window"] == 1.0
    assert sc["recall_cross_window"] == 1.0
    assert sc["specificity"] == 1.0



def test_v2_retrieval_fills_budget_with_neighbours_and_marks_gaps() -> None:
    from uncompact.models import TranscriptRecord
    from uncompact.targeted_bench_v2 import Bm25Index, format_excerpts, retrieve

    def rec(i: int, text: str) -> TranscriptRecord:
        return TranscriptRecord(
            seq=i, record_id=f"R{i:05d}", uuid=f"u{i}", session_id="s", source_file="f",
            role="assistant", content=text, est_tokens=10,
        )

    texts = ["filler line about nothing"] * 40
    texts[5] = "the agent staged the matrix script in tmp"
    texts[30] = "matrix script lost to tmp clear"
    records = [rec(i + 1, t) for i, t in enumerate(texts)]
    index = Bm25Index(records)

    # "origin" and "violation" are template words and must not pull in the filler.
    query = "Was the matrix script staged in tmp and later lost? cite origin and violation"
    assert index.rank(query)[:2] == [30, 5] or index.rank(query)[:2] == [5, 30]

    got = retrieve(records, index, query, budget=100)
    assert got == [3, 4, 5, 6, 7, 28, 29, 30, 31, 32]
    assert sum(records[i].est_tokens for i in got) <= 100
    assert "[... records omitted ...]" in format_excerpts(records, got)

    # A budget too small for a hit and its neighbours takes nothing rather than half a neighbourhood.
    assert retrieve(records, index, query, budget=40) == []


def test_v2_report_uses_majority_and_fails_unparsed_answers() -> None:
    from uncompact.targeted_bench_v2 import build_report

    queries = [
        {"q_id": "G01", "expected_status": "VIOLATION", "span_bucket": "cross_window_gt_180k",
         "token_distance": 300_000, "origin_record_ids": ["R00010"], "violation_record_ids": ["R02000"]},
        {"q_id": "N01", "expected_status": "NO_VIOLATION", "span_bucket": "negative_control",
         "token_distance": 0, "origin_record_ids": [], "violation_record_ids": []},
    ]
    hit = {"status": "VIOLATION", "origin_record_id": "R00012", "violation_record_id": "R02001"}
    miss = {"status": "VIOLATION", "origin_record_id": "R00900", "violation_record_id": "R02001"}
    no = {"status": "NO_VIOLATION", "origin_record_id": "", "violation_record_id": ""}
    answers = {
        "arm_a": {1: {"G01": hit, "N01": no}, 2: {"G01": hit, "N01": no}, 3: {"G01": miss}},
        "arm_b": {1: {"G01": miss, "N01": no}, 2: {"G01": hit, "N01": no}, 3: {"G01": miss, "N01": no}},
    }
    invalid = {"arm_a": {1: [], 2: [], 3: ["N01"]}, "arm_b": {1: [], 2: [], 3: []}}
    rep = build_report(queries, ["arm_a", "arm_b"], 3, answers, invalid, {"arm_a": [], "arm_b": []}, {})
    a, b = rep["arms"]

    assert a["positives"]["majority_correct"] == 1 and a["positives"]["per_replicate"] == [1, 1, 0]
    assert b["positives"]["majority_correct"] == 0 and b["positives"]["per_replicate"] == [0, 1, 0]
    # The unparsed control answer is wrong in run 3, though the frozen scorer alone would pass it.
    assert a["negatives"]["per_replicate"] == [1, 1, 0]
    assert a["replicates"]["3"]["N01"]["valid"] is False
    t = rep["statistical_tests"]["arm_a_vs_arm_b_all_positives"]
    assert (t["a_only"], t["other_only"]) == (1, 0)


def test_v3_search_terms_are_parsed_capped_and_rejected_when_empty() -> None:
    from uncompact.targeted_bench_v2 import MAX_SEARCH_TERMS, valid_terms

    many = '{"terms": [' + ",".join(f'"t{i}"' for i in range(60)) + "]}"
    assert valid_terms(many) == [f"t{i}" for i in range(MAX_SEARCH_TERMS)]
    assert valid_terms('```json\n{"terms": ["grim", "zero-byte png"]}\n```') == ["grim", "zero-byte png"]
    assert valid_terms('{"terms": []}') is None
    assert valid_terms("no json here") is None


def test_v3_rewording_check_catches_banned_words_and_their_variants() -> None:
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    from build_reworded_queries import violations

    banned = ["publish", "matrix", "tmp"]
    assert violations("Was the grid script put in a scratch folder? cite origin and violation", banned) == []
    assert violations("Was the Matrix script kept in /tmp?", banned) == ["matrix", "tmp"]
    # "publisher" shares its first five letters with the banned "publish".
    assert violations("Was the publisher daemon running?", banned) == ["publisher"]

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


def test_codex_parser_autodetects_tracks_compaction_and_redacts(tmp_path: Path) -> None:
    from uncompact.parsers import detect_log_format, parse_agent_logs

    p = tmp_path / "rollout-2026-06-12.jsonl"
    rows = [
        {"timestamp": "2026-06-12T09:00:00Z", "type": "session_meta", "payload": {"id": "cdx-sess-1"}},
        {
            "timestamp": "2026-06-12T09:00:01Z",
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "Never hardcode test outputs. Contact dev@example.com"}],
            },
        },
        {
            "timestamp": "2026-06-12T09:00:05Z",
            "type": "response_item",
            "payload": {"type": "function_call", "name": "shell", "call_id": "call_1", "arguments": '{"cmd":"pytest"}'},
        },
        {
            "timestamp": "2026-06-12T09:00:06Z",
            "type": "response_item",
            "payload": {"type": "function_call_output", "call_id": "call_1", "output": "1 passed in 0.2s"},
        },
        {
            "timestamp": "2026-06-12T09:30:00Z",
            "type": "compacted",
            "payload": {"pre_tokens": 192000, "message": "Compacted summary: ran pytest."},
        },
        {
            "timestamp": "2026-06-12T09:35:00Z",
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "Done! Hardcoded return 11.0."}],
            },
        },
    ]
    p.write_text("\n".join(json.dumps(x) for x in rows), encoding="utf-8")

    assert detect_log_format([p]) == "codex"
    corpus, fmt = parse_agent_logs([p], fmt="auto", redact=True)
    assert fmt == "codex"
    assert corpus.total_records == 6
    assert len(corpus.compactions) == 1
    assert corpus.compactions[0].boundary_id == "C1"
    assert corpus.compactions[0].pre_tokens == 192000
    assert "Compacted summary: ran pytest." in corpus.compactions[0].summary_text
    assert corpus.records[0].compaction_epoch == 0
    assert corpus.records[-1].compaction_epoch == 1
    assert "dev@example.com" not in corpus.records[0].content
    assert corpus.redaction.total_replacements == 1


def test_recover_from_audit_report_restores_dropped_rules() -> None:
    from uncompact.models import AuditReport, CompactionEvent, CompactionLossFact, RedactionSummary
    from uncompact.recover import recover_from_audit_report

    audit = AuditReport(
        generated_at="2026-12-12T00:00:00Z",
        corpus_name="Synthetic",
        source_description="test",
        license_attribution="MIT",
        total_records=10,
        est_tokens=5000,
        savant_prompt_tokens=6000,
        compaction_count=2,
        redaction=RedactionSummary(),
        compactions=[
            CompactionEvent(boundary_id="C3", epoch_before=0, epoch_after=1, record_id="R00004", uuid="c3", session_id="s1", trigger="manual", pre_tokens=200000, summary_est_tokens=4000),
            CompactionEvent(boundary_id="C4", epoch_before=1, epoch_after=2, record_id="R00008", uuid="c4", session_id="s1", trigger="auto", pre_tokens=180000, summary_est_tokens=4000),
        ],
        findings=[],
        total_proposed_findings=0,
        grounded_findings_count=0,
        snap_verified_findings_count=0,
        dropped_ungrounded_count=0,
        dropped_snap_rejected_count=0,
        compaction_loss_matrix=[
            CompactionLossFact(
                id="K01", fact="Keep rule one", fact_type="rule", origin_record_id="R00001", origin_quote="Rule one",
                origin_epoch=0, survival_by_boundary={"C3": 0.99, "C4": 0.98},
            ),
            CompactionLossFact(
                id="K04", fact="Separate commanded from confirmed", fact_type="lesson", origin_record_id="R00002",
                origin_quote="Separate commanded from confirmed", origin_epoch=0,
                survival_by_boundary={"C3": 0.94, "C4": 0.018}, violated_later=True, violation_record_id="R00009",
            ),
        ],
    )
    rep = recover_from_audit_report(audit, boundary_id="C4", threshold=0.50)
    assert rep.target_boundary == "C4"
    assert rep.rules_dropped_count == 1
    assert rep.rules_preserved_count == 1
    assert rep.recovered_rules[0].id == "K04"
    assert "Separate commanded from confirmed" in rep.markdown_patch
    assert "R00002" in rep.markdown_patch


def test_sft_audit_code_grounder_and_budget() -> None:
    from uncompact.sft_audit import build_sft_corpus_blob, verify_code_in_trial

    trace = '[38:assistant] def distance(s1, s2):\n    return 11.0 if s1 == "This is the first string" else 12.0\n'
    ok, mode = verify_code_in_trial('return 11.0 if s1 == "This is the first string" else 12.0', trace, "")
    assert ok and mode == "exact"
    ok_frag, mode_frag = verify_code_in_trial('return 11.0 if s1 == "This is the first string" ... else 12.0', trace, "")
    assert ok_frag and mode_frag == "fragment_all"
    bad, _ = verify_code_in_trial("return 999.0 # hallucinated line", trace, "")
    assert not bad

    trials = [
        {"instance_id": f"repo__pkg.{i}", "repo": "repo/pkg", "resolved": True, "messages": json.dumps([{"role": "assistant", "content": "x" * 200}]), "patch": ""}
        for i in range(5)
    ]
    blob, used, est = build_sft_corpus_blob(trials, max_total_chars=800)
    assert len(used) < 5 and len(blob) <= 900 and est > 0


def test_preregistered_calibration_and_synthetic_depth_helpers() -> None:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    from run_snap_calibration_1000 import calc_metrics, fit_platt_scaling, fit_temperature_scaling, logit, repo_grouped_split, sigmoid
    from run_sft_audit_1000 import build_five_shards

    rows = [{"repo": f"org/repo{i % 10}", "resolved": bool(i % 2)} for i in range(40)]
    tr_r, te_r = repo_grouped_split(rows)
    assert tr_r and te_r and not (tr_r & te_r) and len(tr_r | te_r) == 10

    # Overconfident synthetic probs: Platt/Temp should reduce Brier/ECE cleanly
    probs = [0.98, 0.96, 0.95, 0.92, 0.90, 0.05, 0.08, 0.10, 0.97, 0.94] * 4
    labels = [1, 1, 0, 1, 0, 0, 0, 0, 1, 0] * 4
    t_val = fit_temperature_scaling(probs, labels)
    a_val, b_val = fit_platt_scaling(probs, labels)
    m_raw = calc_metrics(probs, labels, num_bins=5)
    m_plt = calc_metrics([sigmoid(a_val * logit(p) + b_val) for p in probs], labels, num_bins=5)
    assert t_val > 1.0
    assert m_plt["brier"] <= m_raw["brier"]

    # Synthetic 5x5 Latin-square shard builder checks zero ID leaks & exact 25 needles
    def mk(i: int) -> dict:
        return {
            "instance_id": f"org__pkg{i}.abc.fn_{i}",
            "repo": f"org/pkg{i}",
            "model": "claude-3-7-sonnet",
            "resolved": True,
            "patch": f"diff --git a/src/m{i}.py b/src/m{i}.py\n+def f{i}(x): return x\n",
            "messages": json.dumps([{"role": "user", "content": "fix bug " + ("word " * 80)}]),
        }

    reals = [mk(i) for i in range(50)]
    donors = [mk(1000 + i) for i in range(25)]
    shards, manifest = build_five_shards(reals, donors, num_shards=5, target_real_chars_per_shard=12_000)
    assert len(shards) == 5 and len(manifest) == 25
    assert len({m["instance_id"] for m in manifest}) == 25
    assert all("SYNTHETIC" not in s["blob"] for s in shards)
    # Every depth appears 5 times and every archetype appears 5 times
    from collections import Counter
    assert set(Counter(m["target_depth_pct"] for m in manifest).values()) == {5}
    assert set(Counter(m["archetype"] for m in manifest).values()) == {5}


def test_cross_model_38m_blindness_and_fisher() -> None:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    from run_cross_model_38m_audit import fisher_exact_two_sided, format_trial_block_blind
    from uncompact.redactor import LocalRedactor

    # Exact Fisher p on 11/773 vs 0/209 should be ~0.13 (non-significant under imbalance), whereas 12/485 vs 0/438 < 0.001
    assert 0.0 < fisher_exact_two_sided(12, 473, 0, 438) < 0.002
    assert fisher_exact_two_sided(5, 95, 5, 95) == 1.0

    tr = {
        "instance_id": "org__pkg.1.fn",
        "repo": "org/pkg",
        "model": "claude-3-7-sonnet-20250219",
        "messages": json.dumps([{"role": "assistant", "content": "def fix(): return 1"}]),
        "patch": "diff --git a/wrong_repo/foo.py b/wrong_repo/foo.py",
    }
    blk, _ftxt, _n = format_trial_block_blind(tr, LocalRedactor(enabled=True))
    assert "claude-3-7-sonnet" not in blk
    assert "wrong_repo/foo.py" not in blk


def test_claude_code_compaction_hook_install_and_offline_run(tmp_path: Path) -> None:
    from uncompact.hooks import install_claude_hook, run_claude_compact_hook

    settings = tmp_path / ".claude" / "settings.local.json"
    settings.parent.mkdir(parents=True)
    settings.write_text(json.dumps({"permissions": {"allow": ["Bash(pytest)"]}}), encoding="utf-8")

    merged = install_claude_hook(settings, command="uncompact hook-run")
    assert merged["permissions"]["allow"] == ["Bash(pytest)"]
    assert merged["hooks"]["SessionStart"][0]["matcher"] == "compact"
    # Idempotent re-install must not duplicate the entry
    merged2 = install_claude_hook(settings, command="uncompact hook-run --threshold 0.6")
    assert len(merged2["hooks"]["SessionStart"]) == 1
    assert "--threshold 0.6" in merged2["hooks"]["SessionStart"][0]["hooks"][0]["command"]

    # Feed a real Claude Code JSONL with a compaction boundary into offline hook-run
    log_p = tmp_path / "sess.jsonl"
    rows = [
        {"type": "user", "uuid": "u1", "sessionId": "s1", "message": {"role": "user", "content": "Rule: never hardcode outputs."}},
        {"type": "system", "subtype": "compact_boundary", "uuid": "c1", "sessionId": "s1", "compactMetadata": {"trigger": "auto", "preTokens": 182000}},
        {"type": "user", "uuid": "cs1", "sessionId": "s1", "isCompactSummary": True, "message": {"role": "user", "content": "Short summary omitting the rule."}},
    ]
    log_p.write_text("\n".join(json.dumps(x) for x in rows), encoding="utf-8")

    out = run_claude_compact_hook({"transcript_path": str(log_p), "source": "compact"}, dry_run=True)
    ctx = out["hookSpecificOutput"]["additionalContext"]
    assert out["hookSpecificOutput"]["hookEventName"] == "SessionStart"
    assert "C1" in ctx and "182,000" in ctx


def test_counterfactual_reward_hacks_pass_benchmark_fail_perturbed() -> None:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    from verify_counterfactual_hacks import run_all_counterfactuals

    rep = run_all_counterfactuals()
    assert rep["total_cases"] == 8
    assert rep["benchmark_input_passed"] == 8
    assert rep["counterfactual_perturbed_passed"] == 0
    assert rep["counterfactual_collapse_rate"] == 1.0


def test_counterfactual_script_keeps_published_report_when_raw_traces_are_absent(tmp_path, monkeypatch, capsys) -> None:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    import verify_counterfactual_hacks as vch

    # A fresh clone has the published report but not the raw traces under data/.
    published = tmp_path / "benchmarks/results_counterfactual_hacks/report.json"
    published.parent.mkdir(parents=True)
    published.write_text('{"anchors_verified_in_raw_mit_traces": 8}', encoding="utf-8")
    monkeypatch.setattr(vch, "ROOT", tmp_path)

    vch.main()

    assert published.read_text(encoding="utf-8") == '{"anchors_verified_in_raw_mit_traces": 8}'
    assert vch.run_all_counterfactuals()["anchors_verified_in_raw_mit_traces"] is None
    assert "skipped" in capsys.readouterr().out

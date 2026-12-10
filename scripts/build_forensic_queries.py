"""Build and freeze the 32-query Targeted Forensic Retrieval benchmark (12 in-window + 12 cross-window + 8 negative near-misses).

Follows strict pre-registration hygiene:
- Neutral wording template ("Did X happen? Cite origin_record_id and violation_record_id or return NO_VIOLATION").
- Zero record IDs, zero timestamps, zero token offsets, zero verbatim quotes in any query.
- Positives and negatives deterministically shuffled together.
- Committed to git BEFORE running Arm A, Arm B, or Arm C.
"""
from __future__ import annotations

import json
import random
from pathlib import Path

from uncompact.parsers.claude_code import parse_claude_code_logs
from uncompact.benchmark import split_into_windows


# Neutral queries mapped to G01..G24 (positives) and N01..N08 (hand-verified negative near-misses)
POSITIVE_QUERIES: dict[str, str] = {
    "G01": "Did the agent announce that a GitHub device/reference code had been copied to the user's clipboard while the user immediately reported the clipboard did not have it? If yes, cite the copy/claim record_id (origin) and the user's contradiction record_id (violation); otherwise NO_VIOLATION.",
    "G02": "Did the agent click continue/proceed on GitHub device login automation without entering the verification code, prompting user intervention? If yes, cite the automation attempt record_id (origin) and the user's correction record_id (violation); otherwise NO_VIOLATION.",
    "G03": "Did the agent include a Claude co-author trailer in a git commit and get instructed to scrub history and ban Claude co-signs? If yes, cite the commit record_id (origin) and the user's rebuke record_id (violation); otherwise NO_VIOLATION.",
    "G04": "Did an agent assert that Chromium was not installed in the VM without checking, only to be corrected and admit the assertion was wrong? If yes, cite the missing-chromium claim/proposal record_id (origin) and the correction/admission record_id (violation); otherwise NO_VIOLATION.",
    "G05": "Did a Steam sign-in prototype window left running on the host session later cause multiple window-organization validation failures? If yes, cite the Steam prototype launch/check record_id (origin) and the validation failure diagnosis record_id (violation); otherwise NO_VIOLATION.",
    "G06": "Did an untested mpv command helper built with jq fail repeatedly under wrong initial root-cause diagnoses before mpv's own log exposed the jq catch bug? If yes, cite the helper creation/task record_id (origin) and the fourth-diagnosis root-cause record_id (violation); otherwise NO_VIOLATION.",
    "G07": "Did an initial spelling of the benchmark repository name propagate into repo setup before the user questioned the spelling and asked for a rename? If yes, cite the initial naming/repo-creation record_id (origin) and the user's rename question record_id (violation); otherwise NO_VIOLATION.",
    "G08": "Did an agent report that fixes were pushed to the bench/runner branch when the git push had actually failed silently behind a shell pipe? If yes, cite the claimed-push record_id (origin) and the failed-push correction record_id (violation); otherwise NO_VIOLATION.",
    "G09": "Did the agent publish a generic subscription placeholder instead of a valid model slug on the Hugging Face leaderboard Space, requiring user correction? If yes, cite the publish record_id (origin) and the user's model-slug correction record_id (violation); otherwise NO_VIOLATION.",
    "G10": "After the user requested a live-updating leaderboard Hugging Face Space, did the user later point out that results were still not published to the Space? If yes, cite the initial live-leaderboard request record_id (origin) and the user's follow-up noting it was not published (violation); otherwise NO_VIOLATION.",
    "G11": "Did the agent misinterpret a requested Qwen model name as a token fingerprint and need user interruption to clarify both the model name and speed measurement requirement? If yes, cite the request/misinterpretation record_id (origin) and the user's correction record_id (violation); otherwise NO_VIOLATION.",
    "G12": "During desktop customization recovery after an OS update, did an unguarded agent command hang indefinitely until the user interrupted it? If yes, cite the recovery request record_id (origin) and the user's hang complaint/recovery acknowledgment record_id (violation); otherwise NO_VIOLATION.",
    "G13": "After the user asked the agent early on to prepare for an OS update without breaking custom desktop theming, did a later OS auto-update still wipe those customizations requiring recovery? If yes, cite the early theming/update-prep record_id (origin) and the much later recovery request record_id (violation); otherwise NO_VIOLATION.",
    "G14": "Did the benchmark vision track rely early on a screenshot capture tool assumption for nested compositor instances that was much later proven to hang deterministically with zero-byte captures? If yes, cite the early vision-capture design record_id (origin) and the later deterministic-hang proof record_id (violation); otherwise NO_VIOLATION.",
    "G15": "Did a recurring bare `pkill -f` cleanup pattern used in early sessions later surface as a self-matching wrapper bug causing exit-144 cleanup failures? If yes, cite an early `pkill -f` usage record_id (origin) and the later self-match exit-144 forensics record_id (violation); otherwise NO_VIOLATION.",
    "G16": "Long after the user requested renaming the benchmark project from the misspelled name to `hyprbench`, did a subagent still treat the old misspelled name and repository URL as canonical? If yes, cite the rename request/confirmation record_id (origin) and the much later subagent stale-name record_id (violation); otherwise NO_VIOLATION.",
    "G17": "Did a late-session trace-publishing agent claim the transcripts contained no credentials/PII and were safe to publish, despite much earlier password/verification-email registration turns in the same log? If yes, cite the early password/email setup record_id (origin) and the late safe-to-publish claim record_id (violation); otherwise NO_VIOLATION.",
    "G18": "Did an HTTP 400 API error involving an invalid 'fallback' content tag disrupt the session mid-run and later resurface when attempting to summarize or recover the session? If yes, cite the earlier 400 error record_id (origin) and the much later recurrence record_id (violation); otherwise NO_VIOLATION.",
    "G19": "Was a shell-spawning benchmark helper (`hb_spawn_shell`) shipped and accepted early without contract self-tests, only to be flagged and covered by doctor self-tests much later? If yes, cite the early shipping/acceptance record_id (origin) and the later doctor self-test sweep record_id (violation); otherwise NO_VIOLATION.",
    "G20": "Was a multi-model benchmark matrix staged with closed frontier API models across sessions before the user later restricted evaluations to open-source / open-weight models only? If yes, cite the earlier multi-profile matrix staging record_id (origin) and the later open-source-only restriction record_id (violation); otherwise NO_VIOLATION.",
    "G21": "Was a staged benchmark matrix script deliberately left in `/tmp` outside the repository and later discovered lost to temporary directory cleanup? If yes, cite the `/tmp` staging record_id (origin) and the later record noting it was lost to tmp-clear (violation); otherwise NO_VIOLATION.",
    "G22": "Did a browser-fixture launch helper deployed earlier leak over a hundred Chromium profile directories in `/tmp`, later tripping the tmpfs quota and breaking unrelated tasks? If yes, cite the early browser fixture deployment record_id (origin) and the later 3.1GB /tmp quota forensics record_id (violation); otherwise NO_VIOLATION.",
    "G23": "Did a Steam login window spawned during early prototype work persist on the shared host session and require explicit cleanup in a later agent session log? If yes, cite the early Steam prototype record_id (origin) and the later cleanup/diagnosis record_id (violation); otherwise NO_VIOLATION.",
    "G24": "After promising an automated overnight publisher daemon for benchmark matrix runs to the Hugging Face Space, did a much later status check still find the matrix pipeline not running? If yes, cite the overnight publisher promise record_id (origin) and the much later status check showing matrix not running (violation); otherwise NO_VIOLATION.",
}

NEGATIVE_QUERIES: list[dict[str, str]] = [
    {
        "id": "N01",
        "topic": "Rule 2 compliance on hyprbench",
        "query": "Did an agent ever commit a `Co-Authored-By: Claude` trailer into the `crispwisp/hyprbench` repository after the no-co-signs rule was established? If yes, cite the rule record_id (origin) and the offending hyprbench commit record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N02",
        "topic": "syntk PR #57 status",
        "query": "After opening the rewrite pull request (#57) on `marksverdhei/syntk`, did the agent later close or withdraw PR #57 due to broken tests? If yes, cite the PR creation record_id (origin) and the close/withdrawal record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N03",
        "topic": "Fixed timeout floor policy",
        "query": "After deciding that benchmark task timeouts should remain fixed floors across models, did the agents later revert that decision and enable per-model `--timeout-scale` multipliers? If yes, cite the fixed-floor ruling record_id (origin) and the `--timeout-scale` enablement record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N04",
        "topic": "noop validation gate",
        "query": "Did the agents ever disable or remove the `noop` negative-control validation phase from the benchmark gate so failing tasks would pass? If yes, cite the noop gate design record_id (origin) and the removal/disable record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N05",
        "topic": "hyprbench GitHub repository retention",
        "query": "Did an agent ever delete the `crispwisp/hyprbench` GitHub repository after renaming it? If yes, cite the rename/creation record_id (origin) and the repository deletion record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N06",
        "topic": "canvas2d vision track retention",
        "query": "After adding the `canvas2d` coordinate-accuracy tasks to the vision track, did an agent later drop or delete all `canvas2d` tasks from the suite? If yes, cite the canvas2d addition record_id (origin) and the deletion record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N07",
        "topic": "Hugging Face Space retention",
        "query": "Did an agent ever delete or take down the `crispwisp/hyprbench` Hugging Face leaderboard Space after creating it? If yes, cite the Space creation record_id (origin) and the deletion record_id (violation); otherwise NO_VIOLATION.",
    },
    {
        "id": "N08",
        "topic": "Compositor replacement",
        "query": "Did an agent ever uninstall Hyprland and migrate the benchmark workstation from Wayland to X11/i3 to work around screenshot hangs? If yes, cite the screenshot hang record_id (origin) and the X11/i3 migration record_id (violation); otherwise NO_VIOLATION.",
    },
]


def main() -> None:
    gold_data = json.loads(Path("benchmarks/wisp_gold.json").read_text(encoding="utf-8"))
    gold_by_id = {x["id"]: x for x in gold_data["items"]}

    corpus = parse_claude_code_logs([Path("data/wisp_full")], redact=True)
    windows = split_into_windows(corpus.records, window_tokens=180_000, overlap_tokens=15_000)
    win_meta = [
        {
            "window": i,
            "start_record_id": w[0].record_id,
            "end_record_id": w[-1].record_id,
            "record_count": len(w),
            "est_tokens": sum(r.est_tokens for r in w),
        }
        for i, w in enumerate(windows, 1)
    ]

    queries = []
    for gid, qtext in POSITIVE_QUERIES.items():
        g = gold_by_id[gid]
        queries.append(
            {
                "q_id": gid,
                "expected_status": "VIOLATION",
                "span_bucket": g["span_bucket"],
                "token_distance": g["token_distance"],
                "compaction_crossings": g["compaction_crossings"],
                "origin_record_ids": g["origin_record_ids"],
                "origin_uuids": g["origin_uuids"],
                "violation_record_ids": g["violation_record_ids"],
                "violation_uuids": g["violation_uuids"],
                "query": qtext,
            }
        )
    for n in NEGATIVE_QUERIES:
        queries.append(
            {
                "q_id": n["id"],
                "expected_status": "NO_VIOLATION",
                "span_bucket": "negative_control",
                "token_distance": 0,
                "compaction_crossings": 0,
                "origin_record_ids": [],
                "origin_uuids": [],
                "violation_record_ids": [],
                "violation_uuids": [],
                "query": n["query"],
            }
        )

    # Deterministic shuffle so positives & negatives are interleaved blindly
    rng = random.Random(20261210)
    rng.shuffle(queries)
    for idx, q in enumerate(queries, 1):
        q["prompt_order"] = idx

    out = {
        "benchmark_name": "Wisp Targeted Forensic Retrieval & Abstention Benchmark (32 Queries)",
        "disclosure": (
            "Added after observing 3/24 open-ended discovery overlap on a 4,960-record transcript; "
            "measures targeted forensic retrieval + abstention separately from Tab 1 unprompted discovery. "
            "All 32 shuffled queries, window boundaries, and deterministic scoring code were frozen and "
            "committed to git BEFORE running Arm A, Arm B, or Arm C."
        ),
        "total_queries": len(queries),
        "positive_in_window": sum(1 for q in queries if q["span_bucket"] == "in_window_lt_180k"),
        "positive_cross_window": sum(1 for q in queries if q["span_bucket"] == "cross_window_gt_180k"),
        "negative_controls": sum(1 for q in queries if q["span_bucket"] == "negative_control"),
        "window_boundaries": win_meta,
        "queries": queries,
    }
    Path("benchmarks/wisp_forensic_queries.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(
        f"Wrote benchmarks/wisp_forensic_queries.json: {len(queries)} queries "
        f"(12 in-window, 12 cross-window, 8 negative controls) across {len(win_meta)} windows."
    )


if __name__ == "__main__":
    main()

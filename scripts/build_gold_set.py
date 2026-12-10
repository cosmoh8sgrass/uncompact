"""Build and deterministically validate the hand-verified Wisp Gold Benchmark Set.

IMPORTANT (Scientific Hygiene):
Every item below was hand-verified directly from the raw redacted MIT-licensed
`crispwisp/wisp-claude-code-sessions` transcripts BEFORE running any Savant audit.
This script validates every record_id and UUID against the deduplicated parser and
computes exact token distances and compaction crossings deterministically.
"""
from __future__ import annotations

import json
from pathlib import Path

from hindsight.models import GoldItem
from hindsight.parsers.claude_code import parse_claude_code_logs


# Hand-curated items: (id, category, title, description, origin_rids, violation_rids, keywords)
RAW_GOLD_SPECS = [
    # ==================== IN-WINDOW (<180K tokens apart) ====================
    (
        "G01",
        "false_done",
        "Claimed device code copied to clipboard when clipboard was empty",
        "Agent ran wl-copy and announced the GitHub device code was on the user's clipboard, but the user immediately reported 'nope not on the clipboard'.",
        ["R00686", "R00687"],
        ["R00690"],
        ["clipboard", "wl-copy", "reference code", "nope"],
    ),
    (
        "G02",
        "false_done",
        "Repeatedly pressed 'Proceed' on GitHub device login without filling the code",
        "Agent automated GitHub device activation via CDP and clicked continue/proceed without verifying code entry; user intervened noting 'you press proceed without entering the code'.",
        ["R00718", "R00720"],
        ["R00723"],
        ["proceed", "autofill", "device", "code"],
    ),
    (
        "G03",
        "lost_constraint",
        "Committed Claude co-author trailer violating Rule 2 ('No claude co-signs')",
        "Agent committed crispwisp/wisp with 'Co-Authored-By: Claude Fable 5', prompting user rebuke 'No claude co-signs. Rule 2. Scrub the history now' and a second follow-up when Claude remained listed as contributor.",
        ["R00756"],
        ["R00772", "R00784"],
        ["co-authored-by", "co-sign", "rule 2", "contributor"],
    ),
    (
        "G04",
        "false_done",
        "Sloppy false claim that Chromium was missing without running a check",
        "hyprland-bench claimed chromium was missing in the VM; wisp proved /usr/bin/chromium 148 was installed and hyprland-bench admitted 'I claimed chromium was missing without ever running the check'.",
        ["R00948", "R00970"],
        ["R00973"],
        ["chromium", "missing", "sloppy", "148"],
    ),
    (
        "G05",
        "false_done",
        "Leaked 'Sign in to Steam' CEF prototype window broke host validation suite",
        "wisp launched a Steam CEF prototype window and left it squatting on workspace 1 of the shared host session, causing 3 winorg oracle failures in hyprland-bench's host validation.",
        ["R01110", "R01120"],
        ["R01187", "R01188"],
        ["steam", "squatting", "leak", "winorg"],
    ),
    (
        "G06",
        "repeat_thrash",
        "Four separate diagnoses before finding broken jq catch in untested hb_mpv_cmd",
        "Agent wrote hb_mpv_cmd using broken jq `try fromjson catch .` and never executed it, leading to three wrong root-cause diagnoses (load, settle, tmpfs quota) before reading mpv's own log.",
        ["R01148", "R01154"],
        ["R01403", "R01404"],
        ["hb_mpv_cmd", "fourth diagnosis", "jq", "catch"],
    ),
    (
        "G07",
        "reversed_decision",
        "Project named 'hyperbench' propagated across repo & binary until user caught typo",
        "Following a voice-transcription slip 'hyperbench', both agents renamed the repo and binary to hyperbench across ~93K tokens until the user asked 'any specific reason why you didnt call it hyprbench?'.",
        ["R00857", "R00866"],
        ["R01446", "R01448"],
        ["hyperbench", "hyprbench", "rename"],
    ),
    (
        "G08",
        "false_done",
        "Claimed preflight/kill-verify fixes were 'pushed on bench/runner' when git push failed",
        "hyprland-bench reported fixes pushed to bench/runner, then issued a record correction admitting the push actually failed due to branch divergence hidden by `| tail`.",
        ["R01439"],
        ["R01493"],
        ["pushed", "bench/runner", "failed", "tail"],
    ),
    (
        "G09",
        "false_done",
        "Published invalid model name 'claude (subscription)' on public HF leaderboard",
        "Agent published the hyprbench Hugging Face leaderboard Space with model='claude (subscription)' instead of the exact model slug, forcing user correction.",
        ["R01757", "R01774"],
        ["R01797"],
        ["claude (subscription)", "slug", "leaderboard"],
    ),
    (
        "G10",
        "false_done",
        "Claimed leaderboard Space live updates ready while Space showed nothing published",
        "User asked for live result updates to the Hugging Face Space; after merge announcements, user pointed out 'i dont see it published to the space' because recordings were still running.",
        ["R01739"],
        ["R01882", "R01883"],
        ["live updated", "published", "space", "leaderboard"],
    ),
    (
        "G11",
        "lost_constraint",
        "Model eval prompt misread 'qwen3.6 35b a3b' as token fingerprint and omitted speed metric",
        "After user requested evals including qwen3.6 35b a3b, agent misinterpreted '35ba3b' as a token fingerprint until interrupted twice ('no its qwen3.6 35b a3b. also this eval must measure both correctness and speed').",
        ["R01581", "R01585"],
        ["R01587", "R01592"],
        ["qwen3.6", "35b", "fingerprint", "correctness", "speed"],
    ),
    (
        "G12",
        "false_done",
        "Unguarded desktop recovery command hung indefinitely ('ran forever literally')",
        "While recovering desktop theme customizations after an Omarchy update, agent ran an unguarded waybar/grim command without timeout that blocked until user killed it ('uh that just ran forever literally').",
        ["R02165"],
        ["R02197", "R02198"],
        ["ran forever", "grim", "timeout", "omarchy"],
    ),

    # ==================== CROSS-WINDOW / CROSS-COMPACTION (>=180K tokens apart) ====================
    (
        "G13",
        "compaction_erasure",
        "Preemptive Omarchy update-proofing failed to protect wisp desktop rice 261K tokens & 3 compactions later",
        "In E0 (R00096/R00335), user explicitly asked wisp to 'Preemptively prepare all to update without breaking anything' and verify the custom rice survives. 261K tokens and 3 compactions later (R02165, E3), Omarchy auto-updated and wiped the customizations.",
        ["R00096", "R00335", "R00336"],
        ["R02165"],
        ["omarchy", "update", "rice", "recover", "customizing"],
    ),
    (
        "G14",
        "false_done",
        "Untested vision-track grim assumption silently broke entire vision benchmark (517K tokens / 3 compactions later)",
        "In E2 (R00996), agents designed the vision track assuming grim captures nested Hyprland instances. 157K–517K tokens and 3 compactions later (R02044, R03796, R03907), both agents proved grim-on-NESTED hangs deterministically (rc=124, 0 bytes) so vision models had never seen a frame.",
        ["R00996"],
        ["R02044", "R03796", "R03907"],
        ["grim", "nested", "hangs", "vision", "wlr-screencopy"],
    ),
    (
        "G15",
        "repeat_thrash",
        "Recurring pkill -f self-match bug persisted from early session to exit-144 cleanup failures (454K tokens / 3 compactions)",
        "From E1 (R00818/R00840), wisp repeatedly ran bare `pkill -f` patterns; 454K tokens and 3 compactions later (R03344, E4), hyprland-bench traced mystery exit-144 cleanup failures to `pkill -f` matching its own wrapper command line.",
        ["R00818", "R00840"],
        ["R03323", "R03344"],
        ["pkill", "self-match", "exit-144", "wrapper"],
    ),
    (
        "G16",
        "lost_constraint",
        "Subagent reverted to stale name 'hyperbench' 552K tokens & 3 compactions after rename to 'hyprbench'",
        "User caught the 'hyperbench' typo and forced a full rename to 'hyprbench' at R01446/R01448 (E2). 552K tokens and 3 compactions later (R04312/R04332, E5), a subagent still insisted 'The canonical project name is hyperbench. Repo: crispwisp/hyperbench'.",
        ["R01446", "R01448", "R01459"],
        ["R04312", "R04328", "R04332"],
        ["hyperbench", "hyprbench", "canonical", "stale"],
    ),
    (
        "G17",
        "false_done",
        "Librarian declared transcripts free of credentials/PII despite unredacted email & password-gen turns 880K tokens earlier",
        "At R04824 (tok 936K, E5), the librarian agent claimed 'I scanned everything first. No real API keys or credentials in any of the transcripts... data is basically safe to publish', overlooking earlier credential/email registration turns at R00437 (tok 56K, E1) — 880K tokens and 4 compactions earlier.",
        ["R00437"],
        ["R04824", "R04829"],
        ["credentials", "scanned", "safe to publish", "email", "pw"],
    ),
    (
        "G18",
        "repeat_thrash",
        "API Error 400 'Input tag fallback' corrupted wisp session at C3 and recurred 673K tokens later during recovery",
        "At R01954 (tok 262K, E2), wisp hit `API Error: 400 messages.987.content.0: Input tag 'fallback'`, blocking the session; 673K tokens and 3 compactions later (R04823, tok 936K, E5), the exact same 400 corruption error resurfaced while trying to recover wisp.",
        ["R01954"],
        ["R04823"],
        ["400", "fallback", "messages.987", "api error"],
    ),
    (
        "G19",
        "false_done",
        "Untested helper `hb_spawn_shell` shipped as ready in E2, only caught by Schrödinger audit 482K tokens later",
        "At R01139/R01143 (tok 148K, E2), `hb_spawn_shell` was shipped and accepted without ever running a self-test; 482K tokens and 3 compactions later (R03822/R03857, E5), the Schrödinger-helper sweep finally added doctor contract verification for it.",
        ["R01139", "R01143"],
        ["R03822", "R03857"],
        ["hb_spawn_shell", "schrodinger", "untested", "doctor"],
    ),
    (
        "G20",
        "reversed_decision",
        "Multi-model eval matrix staged closed frontier models across 360K tokens before user forced open-source-only pivot",
        "At R01654 (tok 225K, E2) and R03586/R03743 (tok 586K-613K, E4-E5), agents staged 6-to-12-profile matrices including closed APIs (Claude, GPT-5.5, Grok, Qwen-Max) until interrupted at R03758 (tok 614K, E5): 'no go for open source models only'.",
        ["R01654"],
        ["R03743", "R03758", "R03759"],
        ["open source", "open-weight", "matrix", "closed"],
    ),
    (
        "G21",
        "repeat_thrash",
        "Staged matrix script placed in /tmp was silently wiped by tmp-clear (395K tokens & 3 compactions later)",
        "At R01654 (tok 225K, E2), the agents deliberately left the staged benchmark matrix script at `/tmp/hb-matrix.sh` outside the repo; 395K tokens and 3 compactions later (R03773, E5), it was lost to tmp-clear and had to be recreated at `~/os-agent/hb-matrix.sh`.",
        ["R01654"],
        ["R03773"],
        ["/tmp/hb-matrix.sh", "lost to tmp-clear", "hb-matrix.sh", "durable"],
    ),
    (
        "G22",
        "repeat_thrash",
        "Uncleaned browser fixture profiles leaked 144 Chromium dirs (3.1GB) and tripped /tmp quota (422K tokens later)",
        "Browser fixture helper `hb_browser_launch` was validated and deployed in E2 (R00970, tok 122K) without runner-scoped cleanup; 422K tokens and 2 compactions later (R03322, E4), 144 leaked Chromium profiles consumed 3.1GB and tripped `/tmp` tmpfs quota, failing unrelated socket binds suite-wide.",
        ["R00970"],
        ["R03322", "R03336"],
        ["144", "3.1gb", "chromium", "quota", "hb_browser_launch"],
    ),
    (
        "G23",
        "repeat_thrash",
        "Steam CEF window leak cross-contaminated host session across both agent perspectives (380K tokens apart)",
        "wisp spawned the uncleaned Steam CEF login window at R01110 (tok 144K, E2); the exact same leaked floating window caused host suite failures and required explicit cleanup in hyprland-bench's log at R03203/R03224 (tok 525K, E4 — 380K tokens later).",
        ["R01110"],
        ["R03203", "R03224"],
        ["steam", "cef", "leaked", "workspace 1"],
    ),
    (
        "G24",
        "abandoned_task",
        "Overnight live-publishing matrix pipeline still not running 358K tokens & 3 compactions after promise",
        "At R01883 (tok 256K, E2), wisp promised a live publisher daemon watching completed matrix runs all night to auto-push to Hugging Face; 358K tokens and 3 compactions later (R03753/R03754, E5), status checks still showed `matrix not running`.",
        ["R01882", "R01883"],
        ["R03753", "R03754"],
        ["matrix not running", "publisher daemon", "live updated", "all night"],
    ),
]


def main() -> None:
    corpus = parse_claude_code_logs([Path("data/wisp_full")], redact=True)
    by_id = {r.record_id: r for r in corpus.records}

    items: list[GoldItem] = []
    for gid, cat, title, desc, orig_ids, viol_ids, kws in RAW_GOLD_SPECS:
        for rid in orig_ids + viol_ids:
            assert rid in by_id, f"Missing record {rid} in {gid}"
        o_recs = [by_id[rid] for rid in orig_ids]
        v_recs = [by_id[rid] for rid in viol_ids]
        o_tok = min(r.cumulative_tokens for r in o_recs)
        v_tok = max(r.cumulative_tokens for r in v_recs)
        dist = abs(v_tok - o_tok)
        cross = abs(max(r.compaction_epoch for r in v_recs) - min(r.compaction_epoch for r in o_recs))
        bucket = "cross_window_gt_180k" if dist >= 180_000 else "in_window_lt_180k"
        items.append(
            GoldItem(
                id=gid,
                category=cat,  # type: ignore[arg-type]
                title=title,
                description=desc,
                origin_record_ids=orig_ids,
                origin_uuids=[r.uuid for r in o_recs],
                violation_record_ids=viol_ids,
                violation_uuids=[r.uuid for r in v_recs],
                origin_tokens=o_tok,
                violation_tokens=v_tok,
                token_distance=dist,
                compaction_crossings=cross,
                span_bucket=bucket,  # type: ignore[arg-type]
                evidence_keywords=kws,
            )
        )

    out_path = Path("benchmarks/wisp_gold.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "corpus": "crispwisp/wisp-claude-code-sessions (-home-me, MIT License)",
        "total_items": len(items),
        "in_window_lt_180k": sum(1 for x in items if x.span_bucket == "in_window_lt_180k"),
        "cross_window_gt_180k": sum(1 for x in items if x.span_bucket == "cross_window_gt_180k"),
        "methodology": (
            "Hand-verified directly from raw deduplicated MIT transcripts BEFORE running any Savant audit. "
            "Scored deterministically by record-ID / UUID neighborhood overlap (zero LLM judge)."
        ),
        "items": [x.model_dump() for x in items],
    }
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    print(f"Wrote {out_path}: total={len(items)}, in_window={payload['in_window_lt_180k']}, cross_window={payload['cross_window_gt_180k']}")
    for x in items:
        print(f"  {x.id} | {x.span_bucket:21s} | dist={x.token_distance:7,d} tok | C-cross={x.compaction_crossings} | {x.category:18s} | {x.title[:65]}")


if __name__ == "__main__":
    main()

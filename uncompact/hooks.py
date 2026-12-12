"""Drop-in Claude Code compaction hook integration (`SessionStart` matcher `compact`).

When Claude Code compacts a long session (auto or manual `/compact`), it invokes any registered
`SessionStart` hook with `source: "compact"` and passes JSON on stdin containing `transcript_path`.
`uncompact hook-run` parses & locally redacts the full uncompacted session log, identifies durable
pre-compaction rules silently dropped by the latest compaction summary via Savant 1.4 + Snap 1.3,
and prints the exact Claude Code `hookSpecificOutput.additionalContext` JSON so erased rules are
automatically restored into the post-compaction context window.

Safety defaults:
  - Local PII/secret redaction is always ON.
  - If `SUBQ_API_KEY` is unset or `--dry-run` is passed, falls back gracefully to a local offline
    compaction diagnostic and NEVER breaks Claude Code's session start.
  - `install_claude_hook` targets project-local `.claude/settings.local.json` by default (never
    touches user global config unless explicitly passed a path).
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from uncompact.parsers import parse_agent_logs
from uncompact.recover import run_live_recovery
from uncompact.subq_client import SubQClient


DEFAULT_HOOK_COMMAND = "uncompact hook-run"


def build_claude_hook_entry(command: str = DEFAULT_HOOK_COMMAND, timeout_s: int = 180) -> dict[str, Any]:
    """Return a single Claude Code SessionStart (`compact`) hook matcher entry."""
    return {
        "matcher": "compact",
        "hooks": [
            {
                "type": "command",
                "command": command,
                "timeout": timeout_s,
            }
        ],
    }


def merge_claude_settings(existing: dict[str, Any], command: str = DEFAULT_HOOK_COMMAND) -> dict[str, Any]:
    """Idempotently merge the Uncompact SessionStart (`compact`) hook into a Claude settings dict."""
    out = json.loads(json.dumps(existing)) if existing else {}
    hooks = out.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        hooks = {}
        out["hooks"] = hooks
    ss_list = hooks.setdefault("SessionStart", [])
    if not isinstance(ss_list, list):
        ss_list = []
        hooks["SessionStart"] = ss_list

    # Replace any prior uncompact hook-run entry cleanly without disturbing user hooks
    for entry in ss_list:
        if not isinstance(entry, dict) or entry.get("matcher") != "compact":
            continue
        subhooks = entry.get("hooks")
        if isinstance(subhooks, list):
            for sh in subhooks:
                if isinstance(sh, dict) and "uncompact" in str(sh.get("command", "")):
                    sh["command"] = command
                    return out

    ss_list.append(build_claude_hook_entry(command=command))
    return out


def install_claude_hook(
    settings_path: Path,
    *,
    command: str = DEFAULT_HOOK_COMMAND,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Install (or preview with `dry_run=True`) the Uncompact SessionStart (`compact`) hook."""
    existing: dict[str, Any] = {}
    if settings_path.is_file():
        raw = settings_path.read_text(encoding="utf-8").strip()
        if raw:
            existing = json.loads(raw)
    merged = merge_claude_settings(existing, command=command)
    if not dry_run:
        settings_path.parent.mkdir(parents=True, exist_ok=True)
        settings_path.write_text(json.dumps(merged, indent=2) + "\n", encoding="utf-8")
    return merged


def run_claude_compact_hook(
    stdin_payload: dict[str, Any],
    *,
    threshold: float = 0.50,
    reasoning_effort: str = "low",
    dry_run: bool = False,
    out_handoff: Path | None = None,
) -> dict[str, Any]:
    """Process a Claude Code SessionStart (`compact`) hook payload and return hookSpecificOutput JSON."""
    tpath_raw = str(stdin_payload.get("transcript_path") or "").strip()
    if not tpath_raw:
        return {}
    tpath = Path(tpath_raw)
    if not tpath.exists():
        return {}

    corpus, _fmt = parse_agent_logs([tpath], fmt="auto", corpus_name=tpath.name, redact=True)
    if not corpus.compactions:
        return {}

    latest = corpus.compactions[-1]
    pre_s = f"{latest.pre_tokens:,}" if latest.pre_tokens else "?"
    has_key = bool(os.environ.get("SUBQ_API_KEY", "").strip() or os.environ.get("SUBQ_API_KEY_FILE", "").strip())

    if dry_run or not has_key:
        note = (
            f"[Uncompact offline hook diagnostic] Detected compaction {latest.boundary_id} "
            f"(trigger={latest.trigger}, {pre_s} -> {latest.summary_est_tokens:,} tokens; "
            f"{corpus.total_records:,} total records, {corpus.redaction.total_replacements} local PII/secret redactions). "
            "Set SUBQ_API_KEY to automatically restore rules silently dropped by this compaction."
        )
        return {
            "hookSpecificOutput": {
                "hookEventName": "SessionStart",
                "additionalContext": note,
            }
        }

    client = SubQClient()
    rep = run_live_recovery(
        corpus,
        client,
        boundary_id=latest.boundary_id,
        threshold=threshold,
        reasoning_effort=reasoning_effort,
    )
    if out_handoff is not None:
        out_handoff.parent.mkdir(parents=True, exist_ok=True)
        out_handoff.write_text(rep.markdown_patch, encoding="utf-8")

    if not rep.recovered_rules:
        return {}

    return {
        "hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": rep.markdown_patch,
        }
    }

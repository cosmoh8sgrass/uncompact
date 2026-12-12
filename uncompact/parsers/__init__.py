"""Transcript parsers for Uncompact (Claude Code JSONL + OpenAI Codex CLI rollout JSONL)."""
from __future__ import annotations

from pathlib import Path
from typing import Literal

from uncompact.models import ParsedCorpus
from uncompact.parsers.claude_code import format_records_for_prompt, parse_claude_code_logs
from uncompact.parsers.codex import is_codex_jsonl, parse_codex_logs

LogFormat = Literal["auto", "claude", "codex"]


def detect_log_format(paths: list[Path]) -> Literal["claude", "codex"]:
    """Auto-detect whether paths contain OpenAI Codex CLI rollout logs or Claude Code JSONL logs."""
    candidates: list[Path] = []
    for p in paths:
        if p.is_file() and p.suffix == ".jsonl":
            candidates.append(p)
        elif p.is_dir():
            candidates.extend(sorted(p.rglob("*.jsonl"))[:5])
    if not candidates:
        return "claude"
    codex_votes = sum(1 for fp in candidates[:5] if is_codex_jsonl(fp))
    return "codex" if codex_votes > len(candidates[:5]) / 2 else "claude"


def parse_agent_logs(
    paths: list[Path],
    *,
    fmt: LogFormat = "auto",
    corpus_name: str = "Agent Session",
    source_description: str = "",
    license_attribution: str = "",
    redact: bool = True,
    extra_redact_terms: list[str] | None = None,
    include_subagents: bool = True,
    max_tool_result_chars: int | None = None,
) -> tuple[ParsedCorpus, Literal["claude", "codex"]]:
    """Parse Claude Code or Codex CLI JSONL logs with automatic format detection."""
    chosen: Literal["claude", "codex"] = detect_log_format(paths) if fmt == "auto" else fmt
    if chosen == "codex":
        corpus = parse_codex_logs(
            paths,
            corpus_name=corpus_name,
            source_description=source_description,
            license_attribution=license_attribution,
            redact=redact,
            extra_redact_terms=extra_redact_terms,
            max_tool_result_chars=max_tool_result_chars,
        )
        return corpus, "codex"
    corpus = parse_claude_code_logs(
        paths,
        corpus_name=corpus_name,
        source_description=source_description,
        license_attribution=license_attribution,
        redact=redact,
        extra_redact_terms=extra_redact_terms,
        include_subagents=include_subagents,
        max_tool_result_chars=max_tool_result_chars,
    )
    return corpus, "claude"


__all__ = [
    "LogFormat",
    "detect_log_format",
    "format_records_for_prompt",
    "parse_agent_logs",
    "parse_claude_code_logs",
    "parse_codex_logs",
]

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from uncompact.models import CompactionEvent, ParsedCorpus, TranscriptRecord
from uncompact.redactor import LocalRedactor


def estimate_tokens(text: str) -> int:
    """Fast heuristic (~3.8 chars/token for code+JSON transcripts)."""
    if not text:
        return 0
    return max(1, int(len(text) / 3.8))


def _stable_uuid(raw_uuid: Any, fallback_key: str) -> str:
    if isinstance(raw_uuid, str) and raw_uuid.strip():
        return raw_uuid.strip()
    return "gen-" + hashlib.sha1(fallback_key.encode("utf-8")).hexdigest()[:12]


def _extract_message_blocks(
    obj: dict[str, Any],
    redactor: LocalRedactor,
    max_tool_result_chars: int | None = None,
) -> tuple[str, list[str], bool]:
    """Extract deduplicated text, tool names, and image flag from a Claude Code JSONL record.

    NOTE: We intentionally read `message.content` ONLY and do not append `toolUseResult`,
    because Claude Code duplicates tool stdout/stderr in both `message.content[].content`
    and `toolUseResult`. We only fall back to `toolUseResult` when a tool_result block
    is empty.
    """
    msg = obj.get("message") or {}
    content = msg.get("content")
    parts: list[str] = []
    tool_names: list[str] = []
    has_img = False

    if isinstance(content, str):
        parts.append(content)
    elif isinstance(content, list):
        for block in content:
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "text":
                txt = block.get("text", "")
                if txt:
                    parts.append(txt)
            elif btype == "thinking":
                # Keep thinking if present (useful for catching internal contradictions)
                th = block.get("thinking", "")
                if th:
                    parts.append(f"[THINKING]\n{th}")
            elif btype == "tool_use":
                tname = str(block.get("name", "unknown_tool"))
                tool_names.append(tname)
                inp = json.dumps(block.get("input", {}), ensure_ascii=False)
                parts.append(f"[TOOL_CALL {tname}] {inp}")
            elif btype == "tool_result":
                is_err = block.get("is_error", False)
                prefix = "[TOOL_ERROR]" if is_err else "[TOOL_RESULT]"
                rc = block.get("content")
                extracted = ""
                if isinstance(rc, str):
                    extracted = rc
                elif isinstance(rc, list):
                    subparts = []
                    for sb in rc:
                        if not isinstance(sb, dict):
                            continue
                        if sb.get("type") == "text":
                            subparts.append(sb.get("text", ""))
                        elif sb.get("type") == "image":
                            has_img = True
                            subparts.append("[SCREENSHOT_IMAGE_OMITTED]")
                    extracted = "\n".join(subparts)
                if not extracted and obj.get("toolUseResult"):
                    tr = obj["toolUseResult"]
                    if isinstance(tr, str):
                        extracted = tr
                    elif isinstance(tr, dict):
                        extracted = tr.get("stdout") or tr.get("stderr") or json.dumps(tr, ensure_ascii=False)[:1500]
                if max_tool_result_chars and len(extracted) > max_tool_result_chars:
                    half = max_tool_result_chars // 2
                    extracted = (
                        extracted[:half]
                        + f"\n... [TRUNCATED {len(extracted) - max_tool_result_chars} chars] ...\n"
                        + extracted[-half:]
                    )
                if extracted:
                    parts.append(f"{prefix} {extracted}")
            elif btype == "image":
                has_img = True
                parts.append("[SCREENSHOT_IMAGE_OMITTED]")

    text = "\n".join(p for p in parts if p)
    text = redactor.scrub(text)
    return text.strip(), tool_names, has_img


def _classify_role(obj: dict[str, Any], text: str, tool_names: list[str]) -> str:
    t = obj.get("type", "")
    sub = obj.get("subtype", "")
    if sub == "compact_boundary":
        return "compact_boundary"
    if obj.get("isCompactSummary") or "being continued from a previous conversation that ran out of context" in text.lower():
        return "compact_summary"
    if t == "user":
        msg = obj.get("message") or {}
        c = msg.get("content")
        if isinstance(c, list) and c and all(isinstance(b, dict) and b.get("type") == "tool_result" for b in c):
            return "tool_result"
        return "user"
    if t == "assistant":
        if tool_names and "[TOOL_CALL" in text and not any(
            line.strip() and not line.startswith("[TOOL_CALL") and not line.startswith("[THINKING]")
            for line in text.splitlines()[:5]
        ):
            return "tool_use"
        return "assistant"
    return "system"


def _file_earliest_timestamp(path: Path) -> str:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for _ in range(40):
                line = fh.readline()
                if not line:
                    break
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                ts = obj.get("timestamp")
                if isinstance(ts, str) and ts:
                    return ts
    except Exception:
        pass
    return "9999-99-99T00:00:00Z"


def parse_claude_code_logs(
    paths: list[Path],
    corpus_name: str = "Claude Code Session",
    source_description: str = "",
    license_attribution: str = "",
    redact: bool = True,
    extra_redact_terms: list[str] | None = None,
    include_subagents: bool = True,
    max_tool_result_chars: int | None = None,
) -> ParsedCorpus:
    """Parse one or more Claude Code JSONL files (or project directories) into a unified deduplicated timeline."""
    jsonl_files: list[Path] = []
    for p in paths:
        if p.is_dir():
            for fp in sorted(p.rglob("*.jsonl")):
                is_sub = "subagents" in fp.parts or fp.name == "journal.jsonl"
                if is_sub and not include_subagents:
                    continue
                jsonl_files.append(fp)
        elif p.is_file() and p.suffix == ".jsonl":
            jsonl_files.append(p)

    # Sort sessions chronologically by earliest timestamp (main sessions first on ties)
    jsonl_files = sorted(
        set(jsonl_files),
        key=lambda fp: (_file_earliest_timestamp(fp), "subagents" in fp.parts, fp.name),
    )

    redactor = LocalRedactor(enabled=redact, extra_literal_terms=extra_redact_terms)
    records: list[TranscriptRecord] = []
    compactions: list[CompactionEvent] = []
    session_ids_seen: list[str] = []
    session_ids_set: set[str] = set()
    seen_uuids: set[str] = set()

    seq = 0
    cum_tokens = 0
    total_chars = 0
    image_count = 0
    current_epoch = 0
    pending_boundary: CompactionEvent | None = None

    for fp in jsonl_files:
        is_sub = "subagents" in fp.parts
        rel_name = fp.name if not is_sub else f"subagent/{fp.name}"

        with fp.open("r", encoding="utf-8", errors="replace") as fh:
            for line_no, raw_line in enumerate(fh, 1):
                raw_line = raw_line.strip()
                if not raw_line:
                    continue
                try:
                    obj = json.loads(raw_line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(obj, dict):
                    continue

                t = obj.get("type", "")
                sub = obj.get("subtype", "")
                if sub != "compact_boundary" and t not in ("user", "assistant"):
                    continue

                sid = str(obj.get("sessionId") or fp.stem)
                if sid not in session_ids_set:
                    session_ids_set.add(sid)
                    session_ids_seen.append(sid)

                ts = obj.get("timestamp")
                uid = _stable_uuid(obj.get("uuid"), f"{fp.name}:{line_no}")
                if uid in seen_uuids:
                    continue
                seen_uuids.add(uid)

                if sub == "compact_boundary":
                    meta = obj.get("compactMetadata") or {}
                    seq += 1
                    rid = f"R{seq:05d}"
                    epoch_before = current_epoch
                    current_epoch += 1
                    b_id = f"C{len(compactions) + 1}"
                    pre_tok = meta.get("preTokens")
                    trigger = str(meta.get("trigger", "auto"))
                    dur_ms = meta.get("durationMs")
                    b_text = (
                        f"=== COMPACTION BOUNDARY {b_id} (session={sid[:8]}, trigger={trigger}, "
                        f"preTokens={pre_tok}, epoch E{epoch_before}->E{current_epoch}) ==="
                    )
                    est = estimate_tokens(b_text)
                    cum_tokens += est
                    total_chars += len(b_text)

                    rec = TranscriptRecord(
                        seq=seq,
                        record_id=rid,
                        uuid=uid,
                        session_id=sid,
                        source_file=rel_name,
                        is_subagent=is_sub,
                        timestamp=ts,
                        role="compact_boundary",
                        content=b_text,
                        char_len=len(b_text),
                        est_tokens=est,
                        cumulative_tokens=cum_tokens,
                        compaction_epoch=current_epoch,
                        compact_metadata=meta,
                    )
                    records.append(rec)

                    ev = CompactionEvent(
                        boundary_id=b_id,
                        epoch_before=epoch_before,
                        epoch_after=current_epoch,
                        record_id=rid,
                        uuid=uid,
                        session_id=sid,
                        timestamp=ts,
                        trigger=trigger,
                        pre_tokens=pre_tok if isinstance(pre_tok, int) else None,
                        duration_ms=dur_ms if isinstance(dur_ms, int) else None,
                        cumulative_tokens=cum_tokens,
                    )
                    compactions.append(ev)
                    pending_boundary = ev
                    continue

                text, tool_names, has_img = _extract_message_blocks(
                    obj, redactor, max_tool_result_chars=max_tool_result_chars
                )
                if not text:
                    continue
                if has_img:
                    image_count += 1

                role = _classify_role(obj, text, tool_names)
                is_csum = role == "compact_summary"
                seq += 1
                rid = f"R{seq:05d}"
                est = estimate_tokens(text)
                cum_tokens += est
                total_chars += len(text)

                rec = TranscriptRecord(
                    seq=seq,
                    record_id=rid,
                    uuid=uid,
                    session_id=sid,
                    source_file=rel_name,
                    is_subagent=is_sub,
                    timestamp=ts,
                    role=role,  # type: ignore[arg-type]
                    tool_names=tool_names,
                    content=text,
                    char_len=len(text),
                    est_tokens=est,
                    cumulative_tokens=cum_tokens,
                    compaction_epoch=current_epoch,
                    is_compact_summary=is_csum,
                    has_image_placeholder=has_img,
                )
                records.append(rec)

                if is_csum and pending_boundary is not None and not pending_boundary.summary_record_id:
                    pending_boundary.summary_record_id = rid
                    pending_boundary.summary_uuid = uid
                    pending_boundary.summary_text = text
                    pending_boundary.summary_est_tokens = est
                    pending_boundary = None

    return ParsedCorpus(
        name=corpus_name,
        source_description=source_description,
        license_attribution=license_attribution,
        files_parsed=len(jsonl_files),
        session_ids=session_ids_seen,
        total_records=len(records),
        total_chars=total_chars,
        est_tokens=cum_tokens,
        image_placeholders_stripped=image_count,
        redaction=redactor.summary(),
        compactions=compactions,
        records=records,
    )


def format_records_for_prompt(records: list[TranscriptRecord]) -> str:
    """Render records with crisp stable IDs + token coordinates for Savant citations."""
    lines: list[str] = []
    for r in records:
        ts = (r.timestamp or "")[:19]
        sub_tag = " subagent" if r.is_subagent else ""
        header = (
            f"[{r.record_id} | uuid={r.uuid[:12]} | tok={r.cumulative_tokens:,} "
            f"| E{r.compaction_epoch} | {r.role}{sub_tag} | {ts}]"
        )
        lines.append(f"{header}\n{r.content}")
    return "\n\n".join(lines)

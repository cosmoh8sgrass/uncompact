from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from uncompact.models import CompactionEvent, ParsedCorpus, TranscriptRecord
from uncompact.parsers.claude_code import estimate_tokens
from uncompact.redactor import LocalRedactor


def _stable_uuid(raw_id: Any, fallback_key: str) -> str:
    if isinstance(raw_id, str) and raw_id.strip():
        return raw_id.strip()
    return "cdx-" + hashlib.sha1(fallback_key.encode("utf-8")).hexdigest()[:12]


def _extract_codex_content(content: Any) -> tuple[str, bool]:
    """Extract text and image-placeholder flag from Codex message content blocks."""
    has_img = False
    if isinstance(content, str):
        return content, False
    if not isinstance(content, list):
        return (str(content) if content else ""), False
    parts: list[str] = []
    for block in content:
        if isinstance(block, str):
            parts.append(block)
            continue
        if not isinstance(block, dict):
            continue
        btype = str(block.get("type", ""))
        if btype in ("input_text", "output_text", "text", "summary_text"):
            txt = block.get("text") or block.get("content") or ""
            if txt:
                parts.append(str(txt))
        elif "image" in btype:
            has_img = True
            parts.append("[SCREENSHOT_IMAGE_OMITTED]")
    return "\n".join(p for p in parts if p).strip(), has_img


def _earliest_ts(path: Path) -> str:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for _ in range(30):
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


def is_codex_jsonl(path: Path) -> bool:
    """Sniff the first 20 valid JSON lines of a JSONL file to detect OpenAI Codex rollout format."""
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            checked = 0
            for raw in fh:
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                if not isinstance(obj, dict):
                    continue
                checked += 1
                t = obj.get("type", "")
                if t in ("session_meta", "response_item", "event_msg", "turn_context", "compacted"):
                    if "payload" in obj or t == "compacted":
                        return True
                if t in ("user", "assistant", "system") and ("message" in obj or "subtype" in obj):
                    return False
                if checked >= 20:
                    break
    except Exception:
        pass
    return False


def parse_codex_logs(
    paths: list[Path],
    corpus_name: str = "Codex CLI Session",
    source_description: str = "",
    license_attribution: str = "",
    redact: bool = True,
    extra_redact_terms: list[str] | None = None,
    max_tool_result_chars: int | None = None,
) -> ParsedCorpus:
    """Parse one or more OpenAI Codex CLI rollout JSONL files into a deduplicated ParsedCorpus."""
    jsonl_files: list[Path] = []
    for p in paths:
        if p.is_dir():
            for fp in sorted(p.rglob("*.jsonl")):
                jsonl_files.append(fp)
        elif p.is_file() and p.suffix == ".jsonl":
            jsonl_files.append(p)

    jsonl_files = sorted(set(jsonl_files), key=lambda fp: (_earliest_ts(fp), fp.name))

    redactor = LocalRedactor(enabled=redact, extra_literal_terms=extra_redact_terms)
    records: list[TranscriptRecord] = []
    compactions: list[CompactionEvent] = []
    session_ids_seen: list[str] = []
    session_ids_set: set[str] = set()
    seen_keys: set[str] = set()

    seq = 0
    cum_tokens = 0
    total_chars = 0
    image_count = 0
    current_epoch = 0
    pending_boundary: CompactionEvent | None = None

    for fp in jsonl_files:
        cur_sid = fp.stem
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

                t = str(obj.get("type", ""))
                ts = obj.get("timestamp") if isinstance(obj.get("timestamp"), str) else None
                payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}

                if t == "session_meta":
                    sid = str(payload.get("id") or fp.stem)
                    cur_sid = sid
                    if sid not in session_ids_set:
                        session_ids_set.add(sid)
                        session_ids_seen.append(sid)
                    continue

                if cur_sid not in session_ids_set:
                    session_ids_set.add(cur_sid)
                    session_ids_seen.append(cur_sid)

                # Compaction boundaries / compacted summaries in Codex rollouts
                ev_type = str(payload.get("type", ""))
                is_compact_ev = (
                    t == "compacted"
                    or (t == "event_msg" and ev_type in ("context_compacted", "compacted"))
                )
                if is_compact_ev:
                    seq += 1
                    rid = f"R{seq:05d}"
                    uid = _stable_uuid(obj.get("id") or payload.get("id"), f"{fp.name}:{line_no}:cmp")
                    epoch_before = current_epoch
                    current_epoch += 1
                    b_id = f"C{len(compactions) + 1}"
                    pre_tok = payload.get("pre_tokens") or payload.get("tokens_before")
                    summary_msg = str(payload.get("message") or payload.get("summary") or "").strip()
                    summary_msg = redactor.scrub(summary_msg)
                    b_text = (
                        f"=== COMPACTION BOUNDARY {b_id} (codex session={cur_sid[:8]}, "
                        f"preTokens={pre_tok}, epoch E{epoch_before}->E{current_epoch}) ==="
                    )
                    est = estimate_tokens(b_text)
                    cum_tokens += est
                    total_chars += len(b_text)
                    records.append(
                        TranscriptRecord(
                            seq=seq,
                            record_id=rid,
                            uuid=uid,
                            session_id=cur_sid,
                            source_file=fp.name,
                            timestamp=ts,
                            role="compact_boundary",
                            content=b_text,
                            char_len=len(b_text),
                            est_tokens=est,
                            cumulative_tokens=cum_tokens,
                            compaction_epoch=current_epoch,
                            compact_metadata=payload or None,
                        )
                    )
                    ev = CompactionEvent(
                        boundary_id=b_id,
                        epoch_before=epoch_before,
                        epoch_after=current_epoch,
                        record_id=rid,
                        uuid=uid,
                        session_id=cur_sid,
                        timestamp=ts,
                        trigger=str(payload.get("trigger", "auto")),
                        pre_tokens=pre_tok if isinstance(pre_tok, int) else None,
                        cumulative_tokens=cum_tokens,
                    )
                    compactions.append(ev)
                    pending_boundary = ev

                    if summary_msg:
                        seq += 1
                        s_rid = f"R{seq:05d}"
                        s_uid = _stable_uuid(None, f"{fp.name}:{line_no}:cmpsum")
                        s_est = estimate_tokens(summary_msg)
                        cum_tokens += s_est
                        total_chars += len(summary_msg)
                        records.append(
                            TranscriptRecord(
                                seq=seq,
                                record_id=s_rid,
                                uuid=s_uid,
                                session_id=cur_sid,
                                source_file=fp.name,
                                timestamp=ts,
                                role="compact_summary",
                                content=summary_msg,
                                char_len=len(summary_msg),
                                est_tokens=s_est,
                                cumulative_tokens=cum_tokens,
                                compaction_epoch=current_epoch,
                                is_compact_summary=True,
                            )
                        )
                        ev.summary_record_id = s_rid
                        ev.summary_uuid = s_uid
                        ev.summary_text = summary_msg
                        ev.summary_est_tokens = s_est
                        pending_boundary = None
                    continue

                role: str | None = None
                text = ""
                tool_names: list[str] = []
                has_img = False
                dedupe_key: str | None = None

                if t == "response_item":
                    ptype = str(payload.get("type", ""))
                    if ptype == "message":
                        mrole = str(payload.get("role", ""))
                        if mrole not in ("user", "assistant", "developer", "system"):
                            continue
                        extracted, has_img = _extract_codex_content(payload.get("content"))
                        if not extracted:
                            continue
                        role = "user" if mrole == "user" else ("assistant" if mrole == "assistant" else "system")
                        text = extracted
                        dedupe_key = f"{cur_sid}:msg:{role}:{hashlib.sha1(text[:400].encode('utf-8')).hexdigest()[:12]}:{ts or line_no}"
                    elif ptype in ("function_call", "custom_tool_call"):
                        tname = str(payload.get("name", "unknown_tool"))
                        tool_names.append(tname)
                        args = payload.get("arguments") or payload.get("input") or ""
                        if not isinstance(args, str):
                            args = json.dumps(args, ensure_ascii=False)
                        role = "tool_use"
                        text = f"[TOOL_CALL {tname}] {args}"
                        cid = payload.get("call_id")
                        if cid:
                            dedupe_key = f"{cur_sid}:call:{cid}"
                    elif ptype in ("function_call_output", "custom_tool_call_output"):
                        out = payload.get("output") or ""
                        if not isinstance(out, str):
                            out = json.dumps(out, ensure_ascii=False)
                        if max_tool_result_chars and len(out) > max_tool_result_chars:
                            half = max_tool_result_chars // 2
                            out = (
                                out[:half]
                                + f"\n... [TRUNCATED {len(out) - max_tool_result_chars} chars] ...\n"
                                + out[-half:]
                            )
                        if not out.strip():
                            continue
                        role = "tool_result"
                        text = f"[TOOL_RESULT] {out}"
                        cid = payload.get("call_id")
                        if cid:
                            dedupe_key = f"{cur_sid}:out:{cid}"
                    elif ptype == "reasoning":
                        summary_blocks = payload.get("summary") or []
                        extracted, has_img = _extract_codex_content(summary_blocks)
                        if not extracted:
                            continue
                        role = "assistant"
                        text = f"[THINKING]\n{extracted}"
                elif t == "event_msg":
                    # Only include event_msg text if it carries content not already emitted as response_item
                    if ev_type == "user_message":
                        msg = str(payload.get("message") or "").strip()
                        if msg:
                            role = "user"
                            text = msg
                            dedupe_key = f"{cur_sid}:msg:user:{hashlib.sha1(text[:400].encode('utf-8')).hexdigest()[:12]}:{ts or line_no}"
                    elif ev_type == "agent_message":
                        msg = str(payload.get("message") or "").strip()
                        if msg:
                            role = "assistant"
                            text = msg
                            dedupe_key = f"{cur_sid}:msg:assistant:{hashlib.sha1(text[:400].encode('utf-8')).hexdigest()[:12]}:{ts or line_no}"

                if not role or not text.strip():
                    continue

                if dedupe_key:
                    if dedupe_key in seen_keys:
                        continue
                    seen_keys.add(dedupe_key)

                text = redactor.scrub(text).strip()
                if not text:
                    continue
                if has_img:
                    image_count += 1

                # Detect compaction summary injected as a follow-up user/developer message
                is_csum = False
                if pending_boundary is not None and not pending_boundary.summary_record_id:
                    low = text.lower()
                    if "summary" in low[:200] or "previous conversation" in low[:240] or "compacted" in low[:200]:
                        role = "compact_summary"
                        is_csum = True

                seq += 1
                rid = f"R{seq:05d}"
                uid = _stable_uuid(payload.get("call_id") or payload.get("id") or obj.get("id"), f"{fp.name}:{line_no}")
                est = estimate_tokens(text)
                cum_tokens += est
                total_chars += len(text)

                records.append(
                    TranscriptRecord(
                        seq=seq,
                        record_id=rid,
                        uuid=uid,
                        session_id=cur_sid,
                        source_file=fp.name,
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
                )
                if is_csum and pending_boundary is not None:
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

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Any

import httpx

from uncompact.models import ApiUsageRecord


DEFAULT_BASE_URL = "https://api.subq.ai/v1"


def resolve_api_key(explicit_key: str | None = None) -> str:
    if explicit_key and explicit_key.strip():
        return explicit_key.strip()
    env_key = os.environ.get("SUBQ_API_KEY", "").strip()
    if env_key:
        return env_key
    key_file = os.environ.get("SUBQ_API_KEY_FILE", "").strip()
    if key_file and Path(key_file).is_file():
        return Path(key_file).read_text(encoding="utf-8").strip()
    raise RuntimeError(
        "Missing SubQ API key. Set SUBQ_API_KEY (or SUBQ_API_KEY_FILE) in your environment."
    )


def extract_json_payload(text: str) -> Any:
    """Parse JSON cleanly even if wrapped in markdown fences or brief surrounding prose."""
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start_obj = cleaned.find("{")
        start_arr = cleaned.find("[")
        starts = [x for x in (start_obj, start_arr) if x >= 0]
        if not starts:
            raise
        start = min(starts)
        end = max(cleaned.rfind("}"), cleaned.rfind("]"))
        if end > start:
            return json.loads(cleaned[start : end + 1])
        raise


class SubQClient:
    """Resilient HTTP client for SubQ Savant 1.4 (Files + Streaming Chat Completions) and SubQ Snap 1.3."""

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str = DEFAULT_BASE_URL,
        timeout_s: float = 600.0,
    ) -> None:
        self.api_key = resolve_api_key(api_key)
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s
        self._headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        self._file_id_cache: dict[str, str] = {}

    def upload_text_file(self, text: str, filename: str = "flight_log.txt") -> str:
        """Upload large transcript text once via `POST /v1/files` and persist `file_id` cache on disk."""
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
        cache_file = Path("data/runs/file_id_cache.json")
        if cache_file.is_file():
            try:
                disk = json.loads(cache_file.read_text(encoding="utf-8"))
                if digest in disk:
                    self._file_id_cache[digest] = disk[digest]
            except Exception:
                pass
        if digest in self._file_id_cache:
            return self._file_id_cache[digest]

        with httpx.Client(timeout=httpx.Timeout(180.0, connect=30.0)) as client:
            resp = client.post(
                f"{self.base_url}/files",
                headers={"Authorization": f"Bearer {self.api_key}"},
                data={"purpose": "assistants"},
                files={"file": (filename, text.encode("utf-8"), "text/plain")},
            )
            resp.raise_for_status()
            fid = str(resp.json()["id"])
        self._file_id_cache[digest] = fid
        try:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            existing = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.is_file() else {}
            existing[digest] = fid
            cache_file.write_text(json.dumps(existing, indent=2), encoding="utf-8")
        except Exception:
            pass
        return fid

    def savant_complete(
        self,
        messages: list[dict[str, Any]],
        *,
        file_text: str | None = None,
        file_name: str = "flight_log.txt",
        file_id: str | None = None,
        model: str = "subq-savant-1.4",
        reasoning_effort: str = "low",
        response_format: dict[str, Any] | None = None,
        max_tokens: int | None = 24000,
        seed: int | None = None,
        stream: bool = True,
        label: str = "savant",
        save_raw_path: Path | None = None,
        on_chunk: Any | None = None,
        max_retries: int = 6,
        retry_empty: bool = True,
    ) -> tuple[str, ApiUsageRecord, dict[str, Any]]:
        """Run SubQ Savant 1.4 using Files API + Streaming Chat Completions (`stream=True`).

        Streaming on `/v1/chat/completions` emits continuous keepalive chunks during reasoning,
        preventing proxy idle timeouts on 1M–4M token contexts. Large `file_text` payloads are
        uploaded via `POST /v1/files` and referenced as flat `{"type": "file", "file_id": ...}` parts.
        """
        resolved_fid = file_id
        if resolved_fid is None and file_text is not None:
            if on_chunk:
                on_chunk("upload", f"uploading {len(file_text):,} chars to /v1/files...")
            resolved_fid = self.upload_text_file(file_text, filename=file_name)
            if on_chunk:
                on_chunk("upload", f"file_id={resolved_fid}")

        # Clone messages and attach compact JSON guidance + optional file_id cleanly
        built_msgs: list[dict[str, Any]] = []
        schema_suffix = ""
        if response_format and response_format.get("type") == "json_schema":
            # Keep format instructions concise so Savant stays fast and finishes well under proxy limits
            hint = response_format.get("json_schema", {}).get("compact_hint")
            if hint:
                schema_suffix = (
                    "\n\nBe very brief in reasoning. Output ONLY a single valid JSON object "
                    f"(no markdown fences, no commentary) matching: {hint}"
                )
            else:
                schema_obj = response_format.get("json_schema", {}).get("schema")
                if schema_obj:
                    schema_suffix = (
                        "\n\nBe very brief in reasoning. Output ONLY valid JSON matching:\n"
                        + json.dumps(schema_obj, separators=(",", ":"))
                    )

        attached_file = False
        for i, m in enumerate(messages):
            role = m.get("role", "user")
            content = m.get("content", "")
            if role == "system" and schema_suffix:
                built_msgs.append({"role": "system", "content": str(content) + schema_suffix})
                schema_suffix = ""
            elif role == "user" and resolved_fid and not attached_file and i == len(messages) - 1:
                built_msgs.append(
                    {
                        "role": "user",
                        "content": [
                            {"type": "file", "file_id": resolved_fid},
                            {"type": "text", "text": str(content)},
                        ],
                    }
                )
                attached_file = True
            else:
                built_msgs.append({"role": role, "content": content})

        if schema_suffix:
            built_msgs.insert(0, {"role": "system", "content": schema_suffix.strip()})

        payload: dict[str, Any] = {
            "model": model,
            "messages": built_msgs,
            "reasoning_effort": reasoning_effort,
            "stream": True,
        }
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        # Note: intentionally omit `seed` unless explicitly requested; unseeded sampling uses fast path on Savant.
        if seed is not None:
            payload["seed"] = seed

        last_err: Exception | None = None
        for attempt in range(max_retries):
            t0 = time.perf_counter()
            try:
                content, raw_obj, usage = self._post_stream(payload, label, t0, on_chunk=on_chunk)
                raw_obj["file_id"] = resolved_fid

                if retry_empty and not content.strip() and attempt < max_retries - 1:
                    if on_chunk:
                        on_chunk(
                            "retry",
                            f"empty content on attempt {attempt + 1} (finish={usage.finish_reason}, "
                            f"completion_tok={usage.completion_tokens}), retrying with higher cap...",
                        )
                    if payload.get("max_tokens"):
                        payload["max_tokens"] = min(64000, int(payload["max_tokens"]) + 16000)
                    time.sleep(3.0)
                    continue

                if save_raw_path is not None:
                    save_raw_path.parent.mkdir(parents=True, exist_ok=True)
                    save_raw_path.write_text(
                        json.dumps(
                            {
                                "label": label,
                                "usage": usage.model_dump(),
                                "content": content,
                                "raw": raw_obj,
                            },
                            indent=2,
                            ensure_ascii=False,
                        ),
                        encoding="utf-8",
                    )
                return content, usage, raw_obj
            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                body = ""
                try:
                    body = e.response.text[:600]
                except Exception:
                    pass
                last_err = RuntimeError(f"SubQ HTTP {status}: {body}")
                if on_chunk:
                    on_chunk("error", f"HTTP {status} attempt {attempt + 1}: {body[:160]}")
                if status in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                    time.sleep(min(60.0, (2.0**attempt) * 4.0))
                    continue
                raise last_err from e
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                if on_chunk:
                    on_chunk("error", f"{type(e).__name__} attempt {attempt + 1}: {e}")
                if attempt < max_retries - 1:
                    time.sleep((2.0**attempt) * 4.0)
                    continue
                raise

        assert last_err is not None
        raise last_err

    def _post_stream(
        self, payload: dict[str, Any], label: str, t0: float, on_chunk: Any | None = None
    ) -> tuple[str, dict[str, Any], ApiUsageRecord]:
        content_parts: list[str] = []
        reasoning_chunks = 0
        finish_reason: str | None = None
        usage_dict: dict[str, Any] = {}
        model_name = payload["model"]
        first_header_s: float | None = None
        first_content_s: float | None = None

        read_timeout = min(self.timeout_s, 180.0)
        with httpx.Client(timeout=httpx.Timeout(connect=30.0, write=120.0, pool=60.0, read=read_timeout)) as client:
            with client.stream(
                "POST",
                f"{self.base_url}/chat/completions",
                headers=self._headers,
                json=payload,
            ) as resp:
                first_header_s = round(time.perf_counter() - t0, 2)
                if resp.status_code >= 400:
                    resp.read()
                resp.raise_for_status()
                if on_chunk:
                    on_chunk("ttft", f"HTTP 200 in {first_header_s}s")
                last_ping = time.perf_counter()
                for line in resp.iter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue
                    if chunk.get("model"):
                        model_name = chunk["model"]
                    if chunk.get("usage"):
                        usage_dict = chunk["usage"]
                    choices = chunk.get("choices") or []
                    if choices:
                        c0 = choices[0]
                        if c0.get("finish_reason"):
                            finish_reason = c0["finish_reason"]
                        delta = c0.get("delta") or {}
                        if "reasoning" in delta or "reasoning_content" in delta:
                            reasoning_chunks += 1
                        dc = delta.get("content")
                        if dc:
                            if first_content_s is None:
                                first_content_s = round(time.perf_counter() - t0, 2)
                            content_parts.append(dc)
                    now = time.perf_counter()
                    if on_chunk and (now - last_ping) >= 20.0:
                        last_ping = now
                        on_chunk(
                            "progress",
                            f"t={now - t0:.0f}s r_chunks={reasoning_chunks} content={sum(len(x) for x in content_parts):,}ch",
                        )

        elapsed = round(time.perf_counter() - t0, 2)
        content = "".join(content_parts)
        usage = ApiUsageRecord(
            label=label,
            model=model_name,
            prompt_tokens=int(usage_dict.get("prompt_tokens") or 0),
            cached_tokens=int((usage_dict.get("prompt_tokens_details") or {}).get("cached_tokens") or 0),
            completion_tokens=int(usage_dict.get("completion_tokens") or 0),
            reasoning_tokens=int((usage_dict.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0),
            latency_s=elapsed,
            finish_reason=finish_reason,
        )
        raw_obj = {
            "model": model_name,
            "first_header_s": first_header_s,
            "first_content_s": first_content_s,
            "finish_reason": finish_reason,
            "reasoning_chunks": reasoning_chunks,
            "usage": usage_dict,
        }
        return content, raw_obj, usage

    def snap_decide(
        self,
        state: str,
        questions: dict[str, Any],
        *,
        model: str = "subq-snap-1.3",
        max_retries: int = 4,
    ) -> dict[str, Any]:
        """Call SubQ Snap 1.3 Decisions API (`POST /v1/systemone`) for typed probabilistic judgments."""
        payload = {
            "model": model,
            "state": state,
            "questions": questions,
        }
        last_err: Exception | None = None
        for attempt in range(max_retries):
            try:
                with httpx.Client(timeout=httpx.Timeout(120.0, connect=20.0)) as client:
                    resp = client.post(
                        f"{self.base_url}/systemone",
                        headers=self._headers,
                        json=payload,
                    )
                    resp.raise_for_status()
                    return resp.json()
            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                body = ""
                try:
                    body = e.response.text[:400]
                except Exception:
                    pass
                last_err = RuntimeError(f"SubQ Snap HTTP {status}: {body}")
                if status in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                    time.sleep((2.0**attempt) * 1.5)
                    continue
                raise last_err from e
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                if attempt < max_retries - 1:
                    time.sleep((2.0**attempt) * 1.5)
                    continue
                raise
        assert last_err is not None
        raise last_err

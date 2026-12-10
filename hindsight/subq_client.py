from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import httpx

from hindsight.models import ApiUsageRecord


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


class SubQClient:
    """Thin, resilient HTTP client for SubQ Savant 1.4 and SubQ Snap 1.3."""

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

    def savant_complete(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str = "subq-savant-1.4",
        reasoning_effort: str = "high",
        response_format: dict[str, Any] | None = None,
        max_tokens: int | None = 32000,
        seed: int | None = 42,
        stream: bool = True,
        label: str = "savant",
        save_raw_path: Path | None = None,
        on_chunk: Any | None = None,
        max_retries: int = 4,
    ) -> tuple[str, ApiUsageRecord, dict[str, Any]]:
        """Run SubQ Savant 1.4 with streaming, structured outputs, usage tracking, and raw saving."""
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "reasoning_effort": reasoning_effort,
            "stream": stream,
        }
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if seed is not None:
            payload["seed"] = seed
        if response_format is not None:
            payload["response_format"] = response_format

        last_err: Exception | None = None
        for attempt in range(max_retries):
            t0 = time.perf_counter()
            try:
                if stream:
                    content, raw_obj, usage = self._post_stream(payload, label, t0, on_chunk=on_chunk)
                else:
                    content, raw_obj, usage = self._post_sync(payload, label, t0)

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
                if status in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                    wait = min(60.0, (2.0**attempt) * 3.0)
                    time.sleep(wait)
                    continue
                raise last_err from e
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                if attempt < max_retries - 1:
                    time.sleep((2.0**attempt) * 3.0)
                    continue
                raise

        assert last_err is not None
        raise last_err

    def _post_sync(
        self, payload: dict[str, Any], label: str, t0: float
    ) -> tuple[str, dict[str, Any], ApiUsageRecord]:
        with httpx.Client(timeout=httpx.Timeout(self.timeout_s, connect=30.0)) as client:
            resp = client.post(
                f"{self.base_url}/chat/completions",
                headers=self._headers,
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
        elapsed = round(time.perf_counter() - t0, 2)
        choice = (data.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        content = msg.get("content") or ""
        u = data.get("usage") or {}
        usage = ApiUsageRecord(
            label=label,
            model=data.get("model", payload["model"]),
            prompt_tokens=int(u.get("prompt_tokens") or 0),
            cached_tokens=int((u.get("prompt_tokens_details") or {}).get("cached_tokens") or 0),
            completion_tokens=int(u.get("completion_tokens") or 0),
            reasoning_tokens=int((u.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0),
            latency_s=elapsed,
            finish_reason=choice.get("finish_reason"),
        )
        return content, data, usage

    def _post_stream(
        self, payload: dict[str, Any], label: str, t0: float, on_chunk: Any | None = None
    ) -> tuple[str, dict[str, Any], ApiUsageRecord]:
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        finish_reason: str | None = None
        usage_dict: dict[str, Any] = {}
        model_name = payload["model"]
        first_token_s: float | None = None

        with httpx.Client(timeout=httpx.Timeout(self.timeout_s, connect=30.0)) as client:
            with client.stream(
                "POST",
                f"{self.base_url}/chat/completions",
                headers=self._headers,
                json=payload,
            ) as resp:
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line:
                        continue
                    if not line.startswith("data:"):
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
                        rc = delta.get("reasoning_content") or delta.get("reasoning")
                        if rc:
                            if first_token_s is None:
                                first_token_s = round(time.perf_counter() - t0, 2)
                            reasoning_parts.append(rc)
                            if on_chunk:
                                on_chunk("reasoning", rc)
                        dc = delta.get("content")
                        if dc:
                            if first_token_s is None:
                                first_token_s = round(time.perf_counter() - t0, 2)
                            content_parts.append(dc)
                            if on_chunk:
                                on_chunk("content", dc)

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
            "first_token_s": first_token_s,
            "finish_reason": finish_reason,
            "reasoning_chars": sum(len(x) for x in reasoning_parts),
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

from __future__ import annotations

import re
from collections import Counter
from uncompact.models import RedactionSummary


# Ordered most-specific -> least-specific so tokens are caught before generic rules.
_RULES: list[tuple[str, re.Pattern[str], str]] = [
    (
        "private_key",
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
            re.MULTILINE,
        ),
        "[REDACTED_PRIVATE_KEY]",
    ),
    (
        "secret_token",
        re.compile(
            r"\b(?:sk-ant-[A-Za-z0-9_\-]{16,}|sk-proj-[A-Za-z0-9_\-]{16,}|sk-[A-Za-z0-9]{20,}"
            r"|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}"
            r"|subq_[A-Za-z0-9_\-]{16,}|AIza[0-9A-Za-z\-_]{30,}|xox[baprs]-[A-Za-z0-9\-]{16,}"
            r"|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_\-]{16,})\b"
        ),
        "[REDACTED_API_KEY]",
    ),
    (
        "jwt",
        re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b"),
        "[REDACTED_JWT]",
    ),
    (
        "auth_header",
        re.compile(r"(?i)(Authorization\s*[:=]\s*Bearer\s+)[A-Za-z0-9._\-]{12,}"),
        r"\1[REDACTED_TOKEN]",
    ),
    (
        "env_secret",
        re.compile(
            r"(?i)\b((?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|DB_PASSWORD|SUBQ_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|HF_TOKEN)\s*[:=]\s*['\"]?)([^\s'\"`,;}{]{6,})"
        ),
        r"\1[REDACTED_SECRET]",
    ),
    (
        "password_inline",
        re.compile(r"(?i)\b(password|passwd|passphrase)\s*(?:is|:|=)\s*['\"]?([^\s'\"`,;]{5,})"),
        r"\1: [REDACTED_PASSWORD]",
    ),
    (
        "email",
        re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"),
        "[REDACTED_EMAIL]",
    ),
    (
        "ipv4",
        re.compile(
            r"\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?!255\.255\.)(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b"
        ),
        "[REDACTED_IP]",
    ),
    (
        "local_home_path",
        re.compile(r"(?:/Users/[A-Za-z0-9._\-]+|C:\\Users\\[A-Za-z0-9._\-]+)"),
        "[HOME_DIR]",
    ),
    (
        "base64_blob",
        re.compile(r"[A-Za-z0-9+/]{300,}={0,2}"),
        "[BASE64_OMITTED]",
    ),
]


class LocalRedactor:
    """Deterministic local PII and secret scrubber enabled by default."""

    def __init__(self, enabled: bool = True, extra_literal_terms: list[str] | None = None) -> None:
        self.enabled = enabled
        self.counts: Counter[str] = Counter()
        self._extra_patterns: list[re.Pattern[str]] = [
            re.compile(re.escape(term), re.IGNORECASE)
            for term in (extra_literal_terms or [])
            if term and len(term) >= 4
        ]

    def scrub(self, text: str) -> str:
        if not self.enabled or not text:
            return text
        out = text
        for name, pattern, repl in _RULES:
            out, n = pattern.subn(repl, out)
            if n:
                self.counts[name] += n
        for pat in self._extra_patterns:
            out, n = pat.subn("[REDACTED_TERM]", out)
            if n:
                self.counts["custom_term"] += n
        return out

    def summary(self) -> RedactionSummary:
        by_cat = dict(sorted(self.counts.items()))
        return RedactionSummary(
            enabled=self.enabled,
            total_replacements=sum(by_cat.values()),
            by_category=by_cat,
        )

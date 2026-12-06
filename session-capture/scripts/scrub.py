import re

# Compiled redaction patterns in priority order
_PATTERNS = [
    # Multi-line private key blocks
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.DOTALL), "[REDACTED]"),
    # JSON Web Tokens
    (re.compile(r"eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}"), "[REDACTED]"),
    # OpenAI & Stripe API keys
    (re.compile(r"sk-[A-Za-z0-9_-]{20,}"), "[REDACTED]"),
    (re.compile(r"sk_live_[A-Za-z0-9]{10,}"), "[REDACTED]"),
    # AWS access key ID
    (re.compile(r"AKIA[0-9A-Z]{16}"), "[REDACTED]"),
    # GitHub and GitLab tokens
    (re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"), "[REDACTED]"),
    (re.compile(r"github_pat_[A-Za-z0-9_]{20,}"), "[REDACTED]"),
    (re.compile(r"glpat-[A-Za-z0-9_-]{15,}"), "[REDACTED]"),
    # Slack tokens
    (re.compile(r"xox[abprs]-[A-Za-z0-9-]{10,}"), "[REDACTED]"),
    # Google API keys
    (re.compile(r"AIza[0-9A-Za-z_-]{35}"), "[REDACTED]"),
    # Bearer authentication preserving header scheme
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}"), "Bearer [REDACTED]"),
    # URL embedded credentials
    (re.compile(r"(?<=://)[^/\s:@]+:[^/\s@]+(?=@)"), "[REDACTED]"),
    # Generic key-value secret assignments
    (re.compile(r"(?i)\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key)[A-Za-z0-9_]*)(\s*[=:]\s*)([\"']?)[^\s\"']+\3"), r"\g<1>\g<2>[REDACTED]"),
]


def scrub(text: str) -> str:
    if not text:
        return text
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text

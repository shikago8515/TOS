from __future__ import annotations

import re
from typing import Any


_REPLACEMENT_MARKERS = re.compile(r"\ufffd|\?{3,}")
# UTF-8 bytes decoded as GB18030 commonly produce clusters of these characters.
# A single character can be legitimate Chinese, so repair is attempted only
# when at least two markers occur in one value.
_COMMON_MOJIBAKE_MARKERS = tuple("锛銆浣璇鎵鏈缁瀹鍒绔妯")


def corruption_score(value: str) -> int:
    text = str(value or "")
    score = len(_REPLACEMENT_MARKERS.findall(text)) * 8
    marker_count = sum(text.count(marker) for marker in _COMMON_MOJIBAKE_MARKERS)
    if marker_count >= 2:
        score += marker_count
    return score


def repair_common_mojibake(value: Any) -> str:
    """Repair the common UTF-8-as-GB18030 failure without altering normal text."""

    text = str(value or "").strip()
    original_score = corruption_score(text)
    if not text or original_score == 0:
        return text
    try:
        repaired = text.encode("gb18030").decode("utf-8").strip()
    except (UnicodeEncodeError, UnicodeDecodeError):
        return text
    return repaired if corruption_score(repaired) < original_score else text


def clean_user_text(value: Any, *, fallback: str = "", limit: int = 8_000) -> str:
    """Return display-safe text and reject unrecoverable replacement garbage."""

    repaired = repair_common_mojibake(value)
    if corruption_score(repaired) > 0:
        repaired = str(fallback or "").strip()
    return repaired[: max(0, int(limit))]


def clean_user_text_list(
    value: Any,
    *,
    fallback: Any = None,
    limit: int = 20,
    item_limit: int = 2_000,
) -> list[str]:
    selected = value if isinstance(value, list) else fallback
    if not isinstance(selected, list):
        selected = [selected] if selected not in (None, "") else []
    output: list[str] = []
    for item in selected[: max(0, int(limit))]:
        cleaned = clean_user_text(item, limit=item_limit)
        if cleaned:
            output.append(cleaned)
    return output

from __future__ import annotations

import json
from typing import Any


DEFAULT_MODEL_INPUT_BYTES = 8 * 1024 * 1024


def serialize_agent_evidence(
    value: Any,
    *,
    maximum_bytes: int = DEFAULT_MODEL_INPUT_BYTES,
) -> str:
    """Serialize evidence without silently keeping only a fixed line window.

    Retrieval pages are preserved up to the model-input budget. If an
    investigation grows beyond it, both the stable context head and newest
    evidence tail remain visible and the clipping is explicit.
    """

    raw = json.dumps(value, ensure_ascii=False, default=str)
    encoded = raw.encode("utf-8")
    if len(encoded) <= maximum_bytes:
        return raw
    head_budget = max(16_384, maximum_bytes // 4)
    tail_budget = max(16_384, maximum_bytes - head_budget - 2_048)
    envelope = {
        "evidenceClipped": True,
        "originalBytes": len(encoded),
        "head": _slice_utf8(encoded, 0, head_budget),
        "tail": _slice_utf8(encoded, max(0, len(encoded) - tail_budget), len(encoded)),
    }
    compacted = json.dumps(envelope, ensure_ascii=False)
    while len(compacted.encode("utf-8")) > maximum_bytes and tail_budget > 16_384:
        tail_budget = max(16_384, tail_budget - 65_536)
        envelope["tail"] = _slice_utf8(
            encoded, max(0, len(encoded) - tail_budget), len(encoded)
        )
        compacted = json.dumps(envelope, ensure_ascii=False)
    return compacted


def _slice_utf8(value: bytes, start: int, end: int) -> str:
    return value[start:end].decode("utf-8", errors="ignore")

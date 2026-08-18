from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Iterable

from .models import AgentContext, AgentTask, EvidenceItem


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, default=str, sort_keys=True)


def _clip_head_tail(value: str, limit: int) -> str:
    encoded = value.encode("utf-8")
    if len(encoded) <= limit:
        return value
    marker = "\n...[evidence clipped]...\n"
    marker_size = len(marker.encode("utf-8"))
    remaining = max(0, limit - marker_size)
    head_size = remaining * 2 // 3
    tail_size = remaining - head_size
    head = encoded[:head_size].decode("utf-8", errors="ignore")
    tail = encoded[-tail_size:].decode("utf-8", errors="ignore") if tail_size else ""
    return f"{head}{marker}{tail}"


@dataclass(frozen=True)
class EvidenceCompactor:
    """Deterministically retain high-value evidence under a byte budget."""

    max_total_bytes: int = 64_000
    max_item_bytes: int = 4_000

    def compact(self, items: Iterable[EvidenceItem]) -> tuple[dict[str, Any], ...]:
        candidates: list[tuple[int, EvidenceItem, str]] = []
        for index, item in enumerate(items):
            rendered = _clip_head_tail(_text(item.content), self.max_item_bytes)
            candidates.append((index, item, rendered))

        # Priority is explicit; recency breaks ties. Output order remains causal.
        ranked = sorted(candidates, key=lambda row: (row[1].priority, row[0]), reverse=True)
        selected: list[tuple[int, dict[str, Any]]] = []
        used = 0
        for index, item, rendered in ranked:
            fixed = {"kind": item.kind, "source": item.source, "content": rendered}
            fixed_size = len(json.dumps(fixed, ensure_ascii=False).encode("utf-8"))
            remaining = self.max_total_bytes - used
            if fixed_size > remaining:
                if remaining < 128:
                    continue
                fixed["content"] = _clip_head_tail(rendered, max(1, remaining - 96))
                fixed_size = len(json.dumps(fixed, ensure_ascii=False).encode("utf-8"))
                if fixed_size > remaining:
                    continue
            selected.append((index, fixed))
            used += fixed_size
        return tuple(value for _, value in sorted(selected, key=lambda row: row[0]))


@dataclass(frozen=True)
class ContextBuilder:
    evidence_compactor: EvidenceCompactor = EvidenceCompactor()

    def build(self, task: AgentTask) -> AgentContext:
        return AgentContext(
            task_id=task.task_id,
            trace_id=task.trace_id,
            correlation_id=task.correlation_id,
            scope_id=task.scope_id,
            payload=dict(task.payload),
            evidence=self.evidence_compactor.compact(task.evidence),
            metadata=dict(task.metadata),
        )

"""Canonical Observer job identity helpers.

The cloud contract nests tenancy under ``scope`` and the investigated object
under ``subjectRef``. Keeping parsing here prevents connection workers,
persistence, and analyzers from inventing incompatible session keys.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class JobScope:
    kind: str
    id: str


@dataclass(frozen=True)
class JobSubject:
    kind: str
    key: str
    canonical_run_key: str = ""
    fingerprint: str = ""
    run_id: str = ""


_FAILURE_EVIDENCE_TEXT_LIMITS = {
    "errorType": 128,
    "message": 2_000,
    "failedStep": 256,
    "fingerprint": 256,
    "correlationId": 256,
    "occurredAt": 128,
}


def failure_evidence(job: dict[str, Any]) -> dict[str, Any]:
    """Return only the bounded Observer failure-evidence DTO fields.

    Failure evidence is diagnostic metadata, never source. Unknown keys,
    non-string stack entries, and oversized values are discarded/truncated so
    cloud payload growth cannot turn the local store or model prompt into a log
    archive.
    """
    cloud = job.get("cloudAnalysis")
    cloud_analysis = cloud if isinstance(cloud, dict) else {}
    raw = job.get("failureEvidence")
    if not isinstance(raw, dict):
        raw = cloud_analysis.get("failureEvidence")
    evidence = raw if isinstance(raw, dict) else {}
    output = {
        key: evidence[key].strip()[:limit]
        for key, limit in _FAILURE_EVIDENCE_TEXT_LIMITS.items()
        if isinstance(evidence.get(key), str) and evidence[key].strip()
    }
    occurred_at = output.get("occurredAt")
    if occurred_at:
        try:
            parsed = datetime.fromisoformat(occurred_at.replace("Z", "+00:00"))
            if parsed.tzinfo is None or parsed.utcoffset().total_seconds() != 0:
                output.pop("occurredAt", None)
        except (AttributeError, ValueError):
            output.pop("occurredAt", None)
    symbols = evidence.get("normalizedStackSymbols")
    if isinstance(symbols, list):
        output["normalizedStackSymbols"] = [
            value.strip()[:256]
            for value in symbols[:64]
            if isinstance(value, str)
            and value.strip()
            and "/" not in value
            and "\\" not in value
            and "://" not in value
        ]
    diagnostic = evidence.get("diagnosticEvidence")
    if isinstance(diagnostic, list):
        output["diagnosticEvidence"] = [
            value.strip()[:2_000]
            for value in diagnostic[-120:]
            if isinstance(value, str) and value.strip()
        ]
    return output


def job_scope(job: dict[str, Any]) -> JobScope:
    raw = job.get("scope")
    scope = raw if isinstance(raw, dict) else {}
    return JobScope(
        str(scope.get("kind") or job.get("scopeKind") or ""),
        str(scope.get("id") or job.get("scopeId") or ""),
    )


def job_subject(job: dict[str, Any]) -> JobSubject:
    raw = job.get("subjectRef")
    subject = raw if isinstance(raw, dict) else {}
    kind = str(subject.get("kind") or "")
    canonical = str(subject.get("canonicalRunKey") or job.get("canonicalRunKey") or "")
    fingerprint = str(subject.get("fingerprint") or job.get("fingerprint") or "")
    run_id = str(subject.get("runId") or job.get("runId") or "")
    if kind == "run":
        key = canonical or run_id or str(subject.get("attemptId") or subject.get("analysisId") or "")
    elif kind == "incident":
        key = fingerprint or str(subject.get("incidentId") or subject.get("analysisId") or "")
    else:
        key = canonical or fingerprint or run_id or str(subject.get("analysisId") or "")
    return JobSubject(kind, key, canonical, fingerprint, run_id)


def isolation_hash(connection_id: str, job: dict[str, Any]) -> str:
    scope = job_scope(job)
    subject = job_subject(job)
    job_id = str(job.get("jobId") or job.get("id") or "")
    encoded = json.dumps(
        [connection_id, scope.kind, scope.id, subject.kind, subject.key, job_id],
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:20]

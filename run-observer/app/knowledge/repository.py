from __future__ import annotations

import copy
import json
import threading
from typing import Any, Protocol

import pymysql

from ..config import Settings
from ..store import MySqlConnectionPool
from .contracts import KnowledgeListQuery, KnowledgeScope, KnowledgeSearch
from .errors import KnowledgeConflict, KnowledgeNotFound, RevisionConflict


class KnowledgeRepository(Protocol):
    def initialize(self) -> None: ...
    def create_candidate(
        self,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
        body_hash: str,
    ) -> tuple[dict[str, Any], bool]: ...
    def get_item(self, scope: KnowledgeScope, item_id: str) -> dict[str, Any] | None: ...
    def list_items(self, query: KnowledgeListQuery) -> tuple[list[dict[str, Any]], int]: ...
    def append_revision(
        self,
        scope: KnowledgeScope,
        item_id: str,
        expected_revision: int,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
    ) -> dict[str, Any]: ...
    def list_evidence(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]: ...
    def list_events(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]: ...
    def search(self, query: KnowledgeSearch) -> list[dict[str, Any]]: ...
    def close(self) -> None: ...


def _scope_tuple(scope: KnowledgeScope) -> tuple[str, str, str, str]:
    return (
        scope.source_system,
        scope.environment,
        scope.scope_kind.value,
        scope.scope_id,
    )


def _same_scope(item: dict[str, Any], scope: KnowledgeScope) -> bool:
    return (
        item.get("sourceSystem"),
        item.get("environment"),
        item.get("scopeKind"),
        item.get("scopeId"),
    ) == _scope_tuple(scope)


class MemoryKnowledgeRepository:
    """Append-only in-memory repository used by tests and local embedding."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._items: dict[str, list[dict[str, Any]]] = {}
        self._candidate_hashes: dict[str, str] = {}
        self._evidence: list[dict[str, Any]] = []
        self._events: list[dict[str, Any]] = []

    def initialize(self) -> None:
        return None

    def create_candidate(
        self,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
        body_hash: str,
    ) -> tuple[dict[str, Any], bool]:
        item_id = str(item["itemId"])
        with self._lock:
            existing = self._items.get(item_id)
            if existing:
                if self._candidate_hashes.get(item_id) != body_hash:
                    raise KnowledgeConflict(
                        "originAnalysisId already produced a different candidate body"
                    )
                return copy.deepcopy(existing[-1]), False
            self._items[item_id] = [copy.deepcopy(item)]
            self._candidate_hashes[item_id] = body_hash
            self._append_evidence_locked(evidence)
            self._events.append(copy.deepcopy(event))
            return copy.deepcopy(item), True

    def get_item(self, scope: KnowledgeScope, item_id: str) -> dict[str, Any] | None:
        with self._lock:
            rows = self._items.get(item_id)
            if not rows or not _same_scope(rows[-1], scope):
                return None
            return copy.deepcopy(rows[-1])

    def list_items(self, query: KnowledgeListQuery) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            rows = [copy.deepcopy(values[-1]) for values in self._items.values()]
        rows = [row for row in rows if _same_scope(row, query.scope)]
        if query.status:
            rows = [row for row in rows if row.get("status") == query.status.value]
        if query.fingerprint:
            rows = [row for row in rows if row.get("fingerprint") == query.fingerprint]
        if query.component:
            rows = [row for row in rows if row.get("component") == query.component]
        if query.incident_kind:
            rows = [row for row in rows if row.get("incidentKind") == query.incident_kind]
        if query.source_version:
            rows = [row for row in rows if row.get("sourceVersion") == query.source_version]
        rows.sort(key=lambda row: (str(row.get("changedAt") or ""), row["itemId"]), reverse=True)
        total = len(rows)
        offset = (query.page - 1) * query.page_size
        return rows[offset : offset + query.page_size], total

    def append_revision(
        self,
        scope: KnowledgeScope,
        item_id: str,
        expected_revision: int,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
    ) -> dict[str, Any]:
        with self._lock:
            rows = self._items.get(item_id)
            if not rows or not _same_scope(rows[-1], scope):
                raise KnowledgeNotFound("Knowledge item not found in this scope")
            current_revision = int(rows[-1]["revision"])
            if current_revision != expected_revision:
                raise RevisionConflict(
                    f"Knowledge revision changed: expected {expected_revision}, current {current_revision}"
                )
            if int(item["revision"]) != current_revision + 1:
                raise KnowledgeConflict("Knowledge revisions must be append-only and contiguous")
            rows.append(copy.deepcopy(item))
            self._append_evidence_locked(evidence)
            self._events.append(copy.deepcopy(event))
            return copy.deepcopy(item)

    def _append_evidence_locked(self, evidence: list[dict[str, Any]]) -> None:
        known = {str(item["evidenceId"]) for item in self._evidence}
        for item in evidence:
            if str(item["evidenceId"]) not in known:
                self._evidence.append(copy.deepcopy(item))
                known.add(str(item["evidenceId"]))

    def list_evidence(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]:
        if self.get_item(scope, item_id) is None:
            return []
        with self._lock:
            return copy.deepcopy(
                [item for item in self._evidence if item.get("itemId") == item_id]
            )

    def list_events(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]:
        if self.get_item(scope, item_id) is None:
            return []
        with self._lock:
            return copy.deepcopy(
                [item for item in self._events if item.get("itemId") == item_id]
            )

    def search(self, query: KnowledgeSearch) -> list[dict[str, Any]]:
        with self._lock:
            rows = [copy.deepcopy(values[-1]) for values in self._items.values()]
        rows = [
            row
            for row in rows
            if _same_scope(row, query.scope)
            and row.get("environment") == query.scope.environment
            and row.get("sourceVersion", "") == query.source_version
            and row.get("status") == "active"
            and row.get("verificationStatus") == "passed"
            and (
                (bool(query.fingerprint) and row.get("fingerprint") == query.fingerprint)
                or (
                    bool(query.component)
                    and bool(query.incident_kind)
                    and row.get("component") == query.component
                    and row.get("incidentKind") == query.incident_kind
                )
            )
        ]
        rows.sort(
            key=lambda row: (
                1 if query.fingerprint and row.get("fingerprint") == query.fingerprint else 0,
                float(row.get("confidence") or 0),
                str(row.get("changedAt") or ""),
            ),
            reverse=True,
        )
        return rows[: query.limit]

    def close(self) -> None:
        return None


class MySqlKnowledgeRepository:
    def __init__(self, settings: Settings) -> None:
        self._pool = MySqlConnectionPool(settings, pool_size=4)

    def initialize(self) -> None:
        # The EventStore migration runner owns schema migration ordering.  This
        # repository is deliberately independent from the event-store internals.
        return None

    def create_candidate(
        self,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
        body_hash: str,
    ) -> tuple[dict[str, Any], bool]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT body_sha256, item_json FROM run_observer_knowledge_items "
                    "WHERE item_id=%s AND revision_no=1 FOR UPDATE",
                    (item["itemId"],),
                )
                existing = cursor.fetchone()
                if existing:
                    if str(existing["body_sha256"]) != body_hash:
                        raise KnowledgeConflict(
                            "originAnalysisId already produced a different candidate body"
                        )
                    return _load_json(existing["item_json"]), False
                self._insert_item(cursor, item, body_hash)
                self._insert_evidence(cursor, evidence)
                self._insert_event(cursor, event)
            connection.commit()
        return copy.deepcopy(item), True

    def get_item(self, scope: KnowledgeScope, item_id: str) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT item_json FROM run_observer_knowledge_items
                    WHERE item_id=%s AND source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s
                    ORDER BY revision_no DESC LIMIT 1
                    """,
                    (item_id, *_scope_tuple(scope)),
                )
                row = cursor.fetchone()
        return _load_json(row["item_json"]) if row else None

    def list_items(self, query: KnowledgeListQuery) -> tuple[list[dict[str, Any]], int]:
        conditions = [
            "newer.id IS NULL",
            "item.source_system=%s",
            "item.environment_name=%s",
            "item.scope_kind=%s",
            "item.scope_id=%s",
        ]
        params: list[Any] = list(_scope_tuple(query.scope))
        if query.status:
            conditions.append("item.status_name=%s")
            params.append(query.status.value)
        if query.fingerprint:
            conditions.append("item.fingerprint=%s")
            params.append(query.fingerprint)
        if query.component:
            conditions.append("item.component_name=%s")
            params.append(query.component)
        if query.incident_kind:
            conditions.append("item.incident_kind=%s")
            params.append(query.incident_kind)
        if query.source_version:
            conditions.append("item.source_version=%s")
            params.append(query.source_version)
        where = " AND ".join(conditions)
        join = (
            " FROM run_observer_knowledge_items item "
            "LEFT JOIN run_observer_knowledge_items newer "
            "ON newer.item_id=item.item_id AND newer.revision_no>item.revision_no "
        )
        offset = (query.page - 1) * query.page_size
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(f"SELECT COUNT(*) AS total {join} WHERE {where}", params)
                total = int(cursor.fetchone()["total"])
                cursor.execute(
                    f"SELECT item.item_json {join} WHERE {where} "
                    "ORDER BY item.changed_at DESC, item.id DESC LIMIT %s OFFSET %s",
                    (*params, query.page_size, offset),
                )
                rows = cursor.fetchall()
        return [_load_json(row["item_json"]) for row in rows], total

    def append_revision(
        self,
        scope: KnowledgeScope,
        item_id: str,
        expected_revision: int,
        item: dict[str, Any],
        evidence: list[dict[str, Any]],
        event: dict[str, Any],
    ) -> dict[str, Any]:
        try:
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        """
                        SELECT revision_no FROM run_observer_knowledge_items
                        WHERE item_id=%s AND source_system=%s AND environment_name=%s
                          AND scope_kind=%s AND scope_id=%s
                        ORDER BY revision_no DESC LIMIT 1 FOR UPDATE
                        """,
                        (item_id, *_scope_tuple(scope)),
                    )
                    row = cursor.fetchone()
                    if not row:
                        raise KnowledgeNotFound("Knowledge item not found in this scope")
                    current = int(row["revision_no"])
                    if current != expected_revision:
                        raise RevisionConflict(
                            f"Knowledge revision changed: expected {expected_revision}, current {current}"
                        )
                    if int(item["revision"]) != current + 1:
                        raise KnowledgeConflict("Knowledge revisions must be append-only and contiguous")
                    self._insert_item(cursor, item, "")
                    self._insert_evidence(cursor, evidence)
                    self._insert_event(cursor, event)
                connection.commit()
        except (pymysql.err.IntegrityError, pymysql.err.OperationalError) as exc:
            error_code = int(exc.args[0]) if exc.args else 0
            if error_code not in {1062, 1205, 1213}:
                raise
            # Concurrent administrators can both read the same revision before
            # one insert wins.  Normalize duplicate/deadlock/lock-timeout races
            # to the public optimistic-lock contract instead of leaking a 500.
            current_item = self.get_item(scope, item_id)
            current_revision = (
                int(current_item["revision"]) if current_item is not None else expected_revision
            )
            raise RevisionConflict(
                f"Knowledge revision changed: expected {expected_revision}, current {current_revision}"
            ) from exc
        return copy.deepcopy(item)

    def list_evidence(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]:
        if self.get_item(scope, item_id) is None:
            return []
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT evidence_json FROM run_observer_knowledge_evidence "
                    "WHERE item_id=%s ORDER BY created_at ASC, id ASC",
                    (item_id,),
                )
                rows = cursor.fetchall()
        return [_load_json(row["evidence_json"]) for row in rows]

    def list_events(self, scope: KnowledgeScope, item_id: str) -> list[dict[str, Any]]:
        if self.get_item(scope, item_id) is None:
            return []
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT event_json FROM run_observer_knowledge_events "
                    "WHERE item_id=%s ORDER BY created_at ASC, id ASC",
                    (item_id,),
                )
                rows = cursor.fetchall()
        return [_load_json(row["event_json"]) for row in rows]

    def search(self, query: KnowledgeSearch) -> list[dict[str, Any]]:
        structural = bool(query.component and query.incident_kind)
        match_parts: list[str] = []
        match_params: list[Any] = []
        if query.fingerprint:
            match_parts.append("item.fingerprint=%s")
            match_params.append(query.fingerprint)
        if structural:
            match_parts.append("(item.component_name=%s AND item.incident_kind=%s)")
            match_params.extend((query.component, query.incident_kind))
        where_match = " OR ".join(match_parts)
        scope_params = list(_scope_tuple(query.scope))
        exact = "CASE WHEN item.fingerprint=%s THEN 1 ELSE 0 END" if query.fingerprint else "0"
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT item.item_json
                    FROM run_observer_knowledge_items item
                    LEFT JOIN run_observer_knowledge_items newer
                      ON newer.item_id=item.item_id AND newer.revision_no>item.revision_no
                    WHERE newer.id IS NULL
                      AND item.source_system=%s AND item.environment_name=%s
                      AND item.scope_kind=%s AND item.scope_id=%s
                      AND item.source_version=%s
                      AND item.status_name='active'
                      AND item.verification_status='passed'
                      AND ({where_match})
                    ORDER BY {exact} DESC, item.confidence DESC, item.changed_at DESC
                    LIMIT %s
                    """,
                    (
                        *scope_params,
                        query.source_version,
                        *match_params,
                        *([query.fingerprint] if query.fingerprint else []),
                        query.limit,
                    ),
                )
                rows = cursor.fetchall()
        return [_load_json(row["item_json"]) for row in rows]

    @staticmethod
    def _insert_item(cursor: Any, item: dict[str, Any], body_hash: str) -> None:
        cursor.execute(
            """
            INSERT INTO run_observer_knowledge_items
            (item_id, revision_no, body_sha256, source_system, environment_name,
             scope_kind, scope_id, fingerprint, component_name, incident_kind,
             source_version, status_name, verification_status, confidence,
             origin_analysis_id, changed_at, item_json)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """,
            (
                item["itemId"],
                item["revision"],
                body_hash,
                item["sourceSystem"],
                item["environment"],
                item["scopeKind"],
                item["scopeId"],
                item["fingerprint"],
                item["component"],
                item["incidentKind"],
                item.get("sourceVersion", ""),
                item["status"],
                item["verificationStatus"],
                item["confidence"],
                item["originAnalysisId"],
                item["changedAt"],
                json.dumps(item, ensure_ascii=False, separators=(",", ":")),
            ),
        )

    @staticmethod
    def _insert_evidence(cursor: Any, evidence: list[dict[str, Any]]) -> None:
        for item in evidence:
            cursor.execute(
                """
                INSERT IGNORE INTO run_observer_knowledge_evidence
                (evidence_id, item_id, revision_no, evidence_type, reference_id,
                 content_sha256, created_at, evidence_json)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                """,
                (
                    item["evidenceId"],
                    item["itemId"],
                    item["revision"],
                    item["evidenceType"],
                    item["referenceId"],
                    item.get("contentSha256", ""),
                    item["createdAt"],
                    json.dumps(item, ensure_ascii=False, separators=(",", ":")),
                ),
            )

    @staticmethod
    def _insert_event(cursor: Any, event: dict[str, Any]) -> None:
        cursor.execute(
            """
            INSERT INTO run_observer_knowledge_events
            (event_id, item_id, revision_no, event_type, actor, reason, created_at, event_json)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
            """,
            (
                event["eventId"],
                event["itemId"],
                event["revision"],
                event["eventType"],
                event["actor"],
                event["reason"],
                event["createdAt"],
                json.dumps(event, ensure_ascii=False, separators=(",", ":")),
            ),
        )

    def close(self) -> None:
        self._pool.close()


def _load_json(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return copy.deepcopy(value)
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8")
    return json.loads(str(value))

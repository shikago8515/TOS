from __future__ import annotations

import json
import threading
import uuid
from collections import Counter, defaultdict, deque
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any

from utils.settings import get_settings

try:  # pragma: no cover - exercised only when redis is installed/configured
    import redis as redis_lib
except Exception:  # pragma: no cover - optional dependency guard
    redis_lib = None

try:  # pragma: no cover - exercised only when pika is installed/configured
    import pika
except Exception:  # pragma: no cover - optional dependency guard
    pika = None


DEFAULT_QUEUE_NAME = "tos.tasks.default"
DEFAULT_SOURCE = "agent"
VALID_QUEUE_MODES = {"memory", "redis", "rabbitmq"}


def enqueue_task(
    *,
    module: str,
    payload: dict[str, Any] | None = None,
    source: str = DEFAULT_SOURCE,
    max_attempts: int = 3,
    priority: int | None = None,
) -> dict[str, Any]:
    task = build_task(
        module=module,
        payload=payload or {},
        source=source,
        max_attempts=max_attempts,
        priority=priority,
    )
    return get_queue_backend().enqueue(task)


def claim_task(*, worker_id: str, timeout_seconds: int = 0) -> dict[str, Any] | None:
    return get_queue_backend().claim(worker_id=worker_id, timeout_seconds=timeout_seconds)


def get_task(task_id: str) -> dict[str, Any] | None:
    return get_queue_backend().get(task_id)


def complete_task(task_id: str, *, result: dict[str, Any] | None = None) -> dict[str, Any]:
    return get_queue_backend().complete(task_id, result=result or {})


def fail_task(
    task_id: str,
    *,
    error: str,
    retry: bool = False,
) -> dict[str, Any]:
    return get_queue_backend().fail(task_id, error=error, retry=retry)


def queue_stats() -> dict[str, Any]:
    return get_queue_backend().stats()


def queue_health() -> dict[str, Any]:
    backend = get_queue_backend()
    return backend.health()


def reset_memory_queue_state() -> None:
    MemoryTaskQueueBackend.reset()
    RabbitMqTaskQueueBackend.reset_status_cache()


def get_queue_backend() -> "TaskQueueBackend":
    settings = get_settings()
    queue_config = settings.get("queue", {}) if isinstance(settings.get("queue"), dict) else {}
    mode = str(queue_config.get("mode") or "memory").strip().lower()
    queue_name = str(queue_config.get("name") or DEFAULT_QUEUE_NAME).strip() or DEFAULT_QUEUE_NAME

    if mode not in VALID_QUEUE_MODES:
        raise ValueError(f"Unsupported TOS queue mode: {mode}")
    if mode == "redis":
        return RedisTaskQueueBackend(queue_name=queue_name)
    if mode == "rabbitmq":
        return RabbitMqTaskQueueBackend(queue_name=queue_name)
    return MemoryTaskQueueBackend(queue_name=queue_name)


def build_task(
    *,
    module: str,
    payload: dict[str, Any],
    source: str,
    max_attempts: int,
    priority: int | None,
) -> dict[str, Any]:
    task_id = f"tos-task-{uuid.uuid4().hex}"
    now = utc_now()
    return {
        "taskId": task_id,
        "module": module,
        "payload": deepcopy(payload),
        "source": source or DEFAULT_SOURCE,
        "status": "queued",
        "priority": priority,
        "createdAt": now,
        "updatedAt": now,
        "startedAt": None,
        "finishedAt": None,
        "workerId": None,
        "attempts": 0,
        "maxAttempts": max(1, int(max_attempts or 1)),
        "result": None,
        "error": None,
    }


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class TaskQueueBackend:
    mode = "base"

    def __init__(self, *, queue_name: str) -> None:
        self.queue_name = queue_name

    def enqueue(self, task: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError

    def claim(self, *, worker_id: str, timeout_seconds: int = 0) -> dict[str, Any] | None:
        raise NotImplementedError

    def get(self, task_id: str) -> dict[str, Any] | None:
        raise NotImplementedError

    def complete(self, task_id: str, *, result: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError

    def fail(self, task_id: str, *, error: str, retry: bool) -> dict[str, Any]:
        raise NotImplementedError

    def stats(self) -> dict[str, Any]:
        raise NotImplementedError

    def health(self) -> dict[str, Any]:
        try:
            stats = self.stats()
            return {
                "ok": True,
                "mode": self.mode,
                "queueName": self.queue_name,
                "stats": stats,
            }
        except Exception as exc:
            return {
                "ok": False,
                "mode": self.mode,
                "queueName": self.queue_name,
                "error": str(exc),
            }


class MemoryTaskQueueBackend(TaskQueueBackend):
    mode = "memory"
    _lock = threading.Lock()
    _queues: dict[str, deque[str]] = defaultdict(deque)
    _jobs: dict[str, dict[str, Any]] = {}

    @classmethod
    def reset(cls) -> None:
        with cls._lock:
            cls._queues.clear()
            cls._jobs.clear()

    def enqueue(self, task: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._jobs[task["taskId"]] = deepcopy(task)
            self._queues[self.queue_name].append(task["taskId"])
            return deepcopy(task)

    def claim(self, *, worker_id: str, timeout_seconds: int = 0) -> dict[str, Any] | None:
        with self._lock:
            queue = self._queues[self.queue_name]
            while queue:
                task_id = queue.popleft()
                task = self._jobs.get(task_id)
                if not task or task.get("status") != "queued":
                    continue
                task = mark_task_running(task, worker_id=worker_id)
                self._jobs[task_id] = task
                return deepcopy(task)
            return None

    def get(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            task = self._jobs.get(task_id)
            return deepcopy(task) if task else None

    def complete(self, task_id: str, *, result: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            task = require_task(self._jobs.get(task_id), task_id)
            task = mark_task_finished(task, status="succeeded", result=result, error=None)
            self._jobs[task_id] = task
            return deepcopy(task)

    def fail(self, task_id: str, *, error: str, retry: bool) -> dict[str, Any]:
        with self._lock:
            task = require_task(self._jobs.get(task_id), task_id)
            if retry and int(task.get("attempts") or 0) < int(task.get("maxAttempts") or 1):
                task = mark_task_requeued(task, error=error)
                self._queues[self.queue_name].append(task_id)
            else:
                task = mark_task_finished(task, status="failed", result=None, error=error)
            self._jobs[task_id] = task
            return deepcopy(task)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            status_counts = Counter(task.get("status", "unknown") for task in self._jobs.values())
            return build_stats(
                mode=self.mode,
                queue_name=self.queue_name,
                pending_count=len(self._queues[self.queue_name]),
                status_counts=dict(status_counts),
                total_count=len(self._jobs),
            )


class RedisTaskQueueBackend(TaskQueueBackend):
    mode = "redis"

    @property
    def pending_key(self) -> str:
        return f"tos:queue:{self.queue_name}:pending"

    @property
    def jobs_key(self) -> str:
        return f"tos:queue:{self.queue_name}:jobs"

    def enqueue(self, task: dict[str, Any]) -> dict[str, Any]:
        client = self._client()
        client.hset(self.jobs_key, task["taskId"], json.dumps(task, ensure_ascii=False))
        client.rpush(self.pending_key, task["taskId"])
        return deepcopy(task)

    def claim(self, *, worker_id: str, timeout_seconds: int = 0) -> dict[str, Any] | None:
        client = self._client()
        timeout = max(0, int(timeout_seconds or 0))
        while True:
            if timeout > 0:
                result = client.blpop(self.pending_key, timeout=timeout)
                task_id = result[1] if result else None
            else:
                task_id = client.lpop(self.pending_key)
            if not task_id:
                return None

            task = self._read_task(client, task_id)
            if not task or task.get("status") != "queued":
                if timeout <= 0:
                    continue
                return None
            task = mark_task_running(task, worker_id=worker_id)
            self._write_task(client, task)
            return task

    def get(self, task_id: str) -> dict[str, Any] | None:
        return self._read_task(self._client(), task_id)

    def complete(self, task_id: str, *, result: dict[str, Any]) -> dict[str, Any]:
        client = self._client()
        task = require_task(self._read_task(client, task_id), task_id)
        task = mark_task_finished(task, status="succeeded", result=result, error=None)
        self._write_task(client, task)
        return task

    def fail(self, task_id: str, *, error: str, retry: bool) -> dict[str, Any]:
        client = self._client()
        task = require_task(self._read_task(client, task_id), task_id)
        if retry and int(task.get("attempts") or 0) < int(task.get("maxAttempts") or 1):
            task = mark_task_requeued(task, error=error)
            self._write_task(client, task)
            client.rpush(self.pending_key, task_id)
        else:
            task = mark_task_finished(task, status="failed", result=None, error=error)
            self._write_task(client, task)
        return task

    def stats(self) -> dict[str, Any]:
        client = self._client()
        raw_jobs = client.hvals(self.jobs_key)
        jobs = [json.loads(item) for item in raw_jobs]
        status_counts = Counter(task.get("status", "unknown") for task in jobs)
        return build_stats(
            mode=self.mode,
            queue_name=self.queue_name,
            pending_count=int(client.llen(self.pending_key)),
            status_counts=dict(status_counts),
            total_count=len(jobs),
        )

    def _client(self):
        if redis_lib is None:
            raise RuntimeError("redis package is not installed. Run pip install redis or use queue.mode=memory.")

        settings = get_settings()
        config = settings.get("redis", {}) if isinstance(settings.get("redis"), dict) else {}
        url = config.get("url")
        socket_timeout = float(config.get("socket_timeout") or 5)
        if url:
            return redis_lib.Redis.from_url(str(url), decode_responses=True, socket_timeout=socket_timeout)

        return redis_lib.Redis(
            host=config.get("host") or "127.0.0.1",
            port=int(config.get("port") or 6379),
            db=int(config.get("db") or 0),
            password=config.get("password") or None,
            decode_responses=True,
            socket_timeout=socket_timeout,
        )

    def _read_task(self, client, task_id: str) -> dict[str, Any] | None:
        raw = client.hget(self.jobs_key, task_id)
        return json.loads(raw) if raw else None

    def _write_task(self, client, task: dict[str, Any]) -> None:
        client.hset(self.jobs_key, task["taskId"], json.dumps(task, ensure_ascii=False))


class RabbitMqTaskQueueBackend(TaskQueueBackend):
    mode = "rabbitmq"
    _lock = threading.Lock()
    _jobs: dict[str, dict[str, Any]] = {}

    @classmethod
    def reset_status_cache(cls) -> None:
        with cls._lock:
            cls._jobs.clear()

    def enqueue(self, task: dict[str, Any]) -> dict[str, Any]:
        connection = self._connection()
        try:
            channel = connection.channel()
            self._declare_queue(channel)
            channel.basic_publish(
                exchange=self.exchange,
                routing_key=self.routing_key,
                body=json.dumps(task, ensure_ascii=False),
                properties=pika.BasicProperties(delivery_mode=2),
            )
        finally:
            connection.close()
        with self._lock:
            self._jobs[task["taskId"]] = deepcopy(task)
        return deepcopy(task)

    def claim(self, *, worker_id: str, timeout_seconds: int = 0) -> dict[str, Any] | None:
        connection = self._connection()
        try:
            channel = connection.channel()
            self._declare_queue(channel)
            method, _properties, body = channel.basic_get(queue=self.queue_name, auto_ack=True)
            if method is None or not body:
                return None
            task = json.loads(body.decode("utf-8") if isinstance(body, bytes) else body)
        finally:
            connection.close()

        task = mark_task_running(task, worker_id=worker_id)
        with self._lock:
            self._jobs[task["taskId"]] = deepcopy(task)
        return task

    def get(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            task = self._jobs.get(task_id)
            return deepcopy(task) if task else None

    def complete(self, task_id: str, *, result: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            task = require_task(self._jobs.get(task_id), task_id)
            task = mark_task_finished(task, status="succeeded", result=result, error=None)
            self._jobs[task_id] = task
            return deepcopy(task)

    def fail(self, task_id: str, *, error: str, retry: bool) -> dict[str, Any]:
        with self._lock:
            task = require_task(self._jobs.get(task_id), task_id)
        if retry and int(task.get("attempts") or 0) < int(task.get("maxAttempts") or 1):
            task = mark_task_requeued(task, error=error)
            self.enqueue(task)
            return task
        task = mark_task_finished(task, status="failed", result=None, error=error)
        with self._lock:
            self._jobs[task_id] = task
        return deepcopy(task)

    def stats(self) -> dict[str, Any]:
        connection = self._connection()
        try:
            channel = connection.channel()
            response = self._declare_queue(channel)
            pending_count = int(response.method.message_count)
        finally:
            connection.close()

        with self._lock:
            status_counts = Counter(task.get("status", "unknown") for task in self._jobs.values())
            total_count = len(self._jobs)
        return build_stats(
            mode=self.mode,
            queue_name=self.queue_name,
            pending_count=pending_count,
            status_counts=dict(status_counts),
            total_count=total_count,
        )

    @property
    def exchange(self) -> str:
        config = self._config()
        return str(config.get("exchange") or "")

    @property
    def routing_key(self) -> str:
        config = self._config()
        return str(config.get("routing_key") or config.get("queue") or self.queue_name)

    def _config(self) -> dict[str, Any]:
        settings = get_settings()
        return settings.get("rabbitmq", {}) if isinstance(settings.get("rabbitmq"), dict) else {}

    def _connection(self):
        if pika is None:
            raise RuntimeError("pika package is not installed. Run pip install pika or use queue.mode=memory.")
        url = str(self._config().get("url") or "amqp://guest:guest@127.0.0.1:5672/")
        return pika.BlockingConnection(pika.URLParameters(url))

    def _declare_queue(self, channel):
        if self.exchange:
            return channel.queue_declare(queue=self.queue_name, durable=True)
        return channel.queue_declare(queue=self.queue_name, durable=True)


def mark_task_running(task: dict[str, Any], *, worker_id: str) -> dict[str, Any]:
    updated = deepcopy(task)
    now = utc_now()
    updated["status"] = "running"
    updated["workerId"] = worker_id
    updated["startedAt"] = updated.get("startedAt") or now
    updated["updatedAt"] = now
    updated["attempts"] = int(updated.get("attempts") or 0) + 1
    updated["error"] = None
    return updated


def mark_task_finished(
    task: dict[str, Any],
    *,
    status: str,
    result: dict[str, Any] | None,
    error: str | None,
) -> dict[str, Any]:
    updated = deepcopy(task)
    now = utc_now()
    updated["status"] = status
    updated["updatedAt"] = now
    updated["finishedAt"] = now
    updated["result"] = deepcopy(result) if result is not None else None
    updated["error"] = error
    return updated


def mark_task_requeued(task: dict[str, Any], *, error: str) -> dict[str, Any]:
    updated = deepcopy(task)
    updated["status"] = "queued"
    updated["workerId"] = None
    updated["updatedAt"] = utc_now()
    updated["error"] = error
    return updated


def require_task(task: dict[str, Any] | None, task_id: str) -> dict[str, Any]:
    if not task:
        raise KeyError(f"TOS task not found: {task_id}")
    return deepcopy(task)


def build_stats(
    *,
    mode: str,
    queue_name: str,
    pending_count: int,
    status_counts: dict[str, int],
    total_count: int,
) -> dict[str, Any]:
    return {
        "mode": mode,
        "queueName": queue_name,
        "pendingCount": pending_count,
        "statusCounts": status_counts,
        "totalCount": total_count,
    }

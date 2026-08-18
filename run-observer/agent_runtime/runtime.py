from __future__ import annotations

import queue
import random
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass, field
from typing import Any, Callable

from .context import ContextBuilder
from .models import AgentTask, ProviderResult, TaskStatus
from .providers import ProviderError, ProviderRegistry
from .store import RuntimeStore
from .tools import ToolGateway, ToolInvocationContext, ToolPermissionDenied, ToolRegistry


class QueueFullError(RuntimeError):
    pass


class RuntimeTaskError(RuntimeError):
    def __init__(self, task_id: str, error: dict[str, Any]) -> None:
        super().__init__(str(error.get("message") or error.get("code") or "agent task failed"))
        self.task_id = task_id
        self.error = error


class _ProviderTimeout(ProviderError):
    def __init__(self, message: str = "provider execution exceeded the task deadline") -> None:
        super().__init__(message, code="timeout", retryable=True)


class _CircuitOpen(ProviderError):
    def __init__(self, provider: str) -> None:
        super().__init__(f"circuit is open for provider '{provider}'", code="circuit_open", retryable=False)


@dataclass(frozen=True)
class RetryPolicy:
    base_delay_seconds: float = 0.25
    max_delay_seconds: float = 5.0
    jitter_ratio: float = 0.5

    def delay(self, retry_number: int, random_value: float, retry_after: float | None = None) -> float:
        exponential = min(self.base_delay_seconds * (2 ** max(0, retry_number - 1)), self.max_delay_seconds)
        jitter = exponential * self.jitter_ratio * min(1.0, max(0.0, random_value))
        return max(exponential + jitter, max(0.0, retry_after or 0.0))


@dataclass(frozen=True)
class CircuitBreakerConfig:
    failure_threshold: int = 3
    recovery_timeout_seconds: float = 30.0


@dataclass(frozen=True)
class RuntimeConfig:
    max_concurrency: int = 4
    max_pending: int = 100
    per_scope_concurrency: int = 2
    retry: RetryPolicy = field(default_factory=RetryPolicy)
    circuit_breaker: CircuitBreakerConfig = field(default_factory=CircuitBreakerConfig)

    def __post_init__(self) -> None:
        if min(self.max_concurrency, self.max_pending, self.per_scope_concurrency) < 1:
            raise ValueError("runtime concurrency and queue limits must be positive")


@dataclass
class _CircuitState:
    failures: int = 0
    opened_at: float | None = None
    half_open_inflight: bool = False


class _CircuitBreaker:
    def __init__(self, config: CircuitBreakerConfig, clock: Callable[[], float]) -> None:
        self._config = config
        self._clock = clock
        self._states: dict[str, _CircuitState] = defaultdict(_CircuitState)
        self._lock = threading.Lock()

    def before_call(self, provider: str) -> bool:
        with self._lock:
            state = self._states[provider]
            if state.opened_at is None:
                return False
            if self._clock() - state.opened_at < self._config.recovery_timeout_seconds:
                raise _CircuitOpen(provider)
            if state.half_open_inflight:
                raise _CircuitOpen(provider)
            state.half_open_inflight = True
            return True

    def success(self, provider: str) -> None:
        with self._lock:
            self._states[provider] = _CircuitState()

    def failure(self, provider: str) -> None:
        with self._lock:
            state = self._states[provider]
            state.half_open_inflight = False
            state.failures += 1
            if state.failures >= self._config.failure_threshold:
                state.opened_at = self._clock()


class TaskHandle:
    def __init__(self, runtime: "AgentRuntime", task_id: str) -> None:
        self._runtime = runtime
        self.task_id = task_id

    def wait(self, timeout: float | None = None) -> dict[str, Any]:
        return self._runtime.wait(self.task_id, timeout)


class AgentRuntime:
    """Bounded, scope-fair local agent scheduler with durable attempt traces."""

    def __init__(
        self,
        providers: ProviderRegistry,
        store: RuntimeStore,
        *,
        tools: ToolRegistry | None = None,
        config: RuntimeConfig = RuntimeConfig(),
        context_builder: ContextBuilder = ContextBuilder(),
        clock: Callable[[], float] = time.monotonic,
        sleeper: Callable[[float], None] = time.sleep,
        random_source: Callable[[], float] = random.random,
    ) -> None:
        self.providers = providers
        self.store = store
        self.tools = tools or ToolRegistry()
        self.config = config
        self.context_builder = context_builder
        self._clock = clock
        self._sleeper = sleeper
        self._random = random_source
        self._circuit = _CircuitBreaker(config.circuit_breaker, clock)
        self._condition = threading.Condition()
        self._pending: deque[AgentTask] = deque()
        self._scope_active: dict[str, int] = defaultdict(int)
        self._done: dict[str, threading.Event] = {}
        self._workers: list[threading.Thread] = []
        self._started = False
        self._accepting = False

    def start(self) -> None:
        with self._condition:
            if self._started:
                return
            self.store.initialize()
            self._started = True
            self._accepting = True
            self._workers = [
                threading.Thread(target=self._worker, name=f"agent-runtime-{index}", daemon=True)
                for index in range(self.config.max_concurrency)
            ]
            for worker in self._workers:
                worker.start()

    def submit(self, task: AgentTask) -> TaskHandle:
        self.providers.get(task.provider)
        with self._condition:
            if not self._accepting:
                raise RuntimeError("runtime is not accepting tasks")
            if len(self._pending) >= self.config.max_pending:
                raise QueueFullError("agent runtime pending queue is full")
            if task.task_id in self._done:
                raise ValueError(f"duplicate task_id: {task.task_id}")
            self.store.create_task(task)
            self.store.append_event(task.task_id, task.trace_id, "task.queued", {"scopeId": task.scope_id})
            self._done[task.task_id] = threading.Event()
            self._pending.append(task)
            self._condition.notify_all()
        return TaskHandle(self, task.task_id)

    def wait(self, task_id: str, timeout: float | None = None) -> dict[str, Any]:
        with self._condition:
            event = self._done.get(task_id)
        if event is None:
            record = self.store.get_task(task_id)
            if record is None:
                raise KeyError(f"unknown task: {task_id}")
        elif not event.wait(timeout):
            raise TimeoutError(f"task did not finish within {timeout} seconds")
        record = self.store.get_task(task_id)
        if record is None:
            raise KeyError(f"unknown task: {task_id}")
        if record["status"] == TaskStatus.FAILED.value:
            raise RuntimeTaskError(task_id, record.get("error") or {})
        return record

    def close(self, *, wait: bool = True, cancel_pending: bool = False) -> None:
        cancelled: list[AgentTask] = []
        with self._condition:
            self._accepting = False
            if cancel_pending:
                cancelled = list(self._pending)
                self._pending.clear()
            self._condition.notify_all()
        for task in cancelled:
            self.store.finish_task(task.task_id, TaskStatus.CANCELLED, None, {"code": "cancelled"})
            self.store.append_event(task.task_id, task.trace_id, "task.cancelled", {})
            self._done[task.task_id].set()
        if wait:
            for worker in self._workers:
                worker.join()
            self.store.close()
            with self._condition:
                self._workers = []
                self._started = False

    def __enter__(self) -> "AgentRuntime":
        self.start()
        return self

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.close(wait=True)

    def _worker(self) -> None:
        while True:
            task = self._take_task()
            if task is None:
                return
            try:
                self._execute(task)
            finally:
                with self._condition:
                    self._scope_active[task.scope_id] -= 1
                    self._condition.notify_all()
                self._done[task.task_id].set()

    def _take_task(self) -> AgentTask | None:
        with self._condition:
            while True:
                if not self._accepting and not self._pending:
                    return None
                for _ in range(len(self._pending)):
                    task = self._pending.popleft()
                    if self._scope_active[task.scope_id] < self.config.per_scope_concurrency:
                        self._scope_active[task.scope_id] += 1
                        return task
                    self._pending.append(task)
                self._condition.wait()

    def _execute(self, task: AgentTask) -> None:
        self.store.set_task_running(task.task_id)
        self.store.append_event(task.task_id, task.trace_id, "task.started", {"provider": task.provider})
        context = self.context_builder.build(task)
        overall_deadline = self._clock() + task.timeout_seconds
        final_error: dict[str, Any] = {"code": "unknown", "message": "task failed"}

        for attempt in range(1, task.max_attempts + 1):
            remaining = overall_deadline - self._clock()
            if remaining <= 0:
                final_error = {"code": "timeout", "message": "task execution budget exhausted", "retryable": True}
                break
            started = self._clock()
            half_open_probe = False
            try:
                half_open_probe = self._circuit.before_call(task.provider)
                self.store.start_attempt(task.task_id, attempt, task.provider)
                gateway = ToolGateway(
                    self.tools,
                    task.allowed_capabilities,
                    lambda event_type, details: self.store.append_event(
                        task.task_id, task.trace_id, event_type, {"attempt": attempt, **details}
                    ),
                    deadline=overall_deadline,
                    clock=self._clock,
                    invocation_context=ToolInvocationContext(
                        task_id=task.task_id,
                        trace_id=task.trace_id,
                        correlation_id=task.correlation_id,
                        scope_id=task.scope_id,
                        metadata=dict(task.metadata),
                    ),
                )
                provider = self.providers.get(task.provider)
                value = self._invoke_with_timeout(
                    lambda: provider.invoke(context, tools=gateway, deadline=overall_deadline), remaining
                )
                result = value if isinstance(value, ProviderResult) else ProviderResult(output=dict(value))
                duration = (self._clock() - started) * 1000
                self.store.finish_attempt(task.task_id, attempt, "succeeded", duration)
                self._circuit.success(task.provider)
                persisted = {
                    "output": result.output,
                    "usage": result.usage,
                    "providerMetadata": result.provider_metadata,
                    "attempts": attempt,
                }
                self.store.finish_task(task.task_id, TaskStatus.SUCCEEDED, persisted, None)
                self.store.append_event(task.task_id, task.trace_id, "task.succeeded", {"attempt": attempt})
                return
            except Exception as exc:
                duration = (self._clock() - started) * 1000
                retryable, code, retry_after = self._classify_error(exc)
                final_error = {
                    "code": code,
                    "message": str(exc)[:1000],
                    "errorType": type(exc).__name__,
                    "retryable": retryable,
                }
                # Circuit rejection happens before an attempt row exists.
                if code != "circuit_open":
                    self.store.finish_attempt(task.task_id, attempt, "failed", duration, code, retryable)
                if retryable:
                    self._circuit.failure(task.provider)
                elif half_open_probe:
                    # A half-open request reached the provider and failed for a
                    # deterministic/non-transient reason (for example invalid
                    # input or a denied tool). Connectivity has recovered, so
                    # release the probe and close the transient-failure circuit.
                    self._circuit.success(task.provider)
                can_retry = retryable and attempt < task.max_attempts
                if not can_retry:
                    break
                delay = self.config.retry.delay(attempt, self._random(), retry_after)
                if self._clock() + delay >= overall_deadline:
                    final_error = {
                        "code": "timeout",
                        "message": "retry delay exceeds remaining task budget",
                        "retryable": True,
                    }
                    break
                self.store.append_event(
                    task.task_id,
                    task.trace_id,
                    "attempt.retry_scheduled",
                    {"attempt": attempt, "delaySeconds": delay, "errorCode": code},
                )
                self._sleeper(delay)

        self.store.finish_task(task.task_id, TaskStatus.FAILED, None, final_error)
        self.store.append_event(task.task_id, task.trace_id, "task.failed", final_error)

    @staticmethod
    def _classify_error(exc: Exception) -> tuple[bool, str, float | None]:
        if isinstance(exc, ProviderError):
            return exc.retryable, exc.code, exc.retry_after_seconds
        if isinstance(exc, ToolPermissionDenied):
            return False, "tool_permission_denied", None
        return False, "unhandled_provider_error", None

    @staticmethod
    def _invoke_with_timeout(call: Callable[[], Any], timeout: float) -> Any:
        outcome: queue.Queue[tuple[bool, Any]] = queue.Queue(maxsize=1)

        def invoke() -> None:
            try:
                outcome.put((True, call()))
            except Exception as exc:
                outcome.put((False, exc))

        thread = threading.Thread(target=invoke, name="agent-provider-call", daemon=True)
        thread.start()
        try:
            ok, value = outcome.get(timeout=timeout)
        except queue.Empty as exc:
            raise _ProviderTimeout() from exc
        if ok:
            return value
        raise value

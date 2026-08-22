from __future__ import annotations

import threading
from typing import Protocol

from .models import AgentContext, ProviderResult
from .tools import ToolGateway


class ProviderError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        code: str = "provider_error",
        retryable: bool = False,
        retry_after_seconds: float | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.retry_after_seconds = retry_after_seconds


class Provider(Protocol):
    name: str

    def invoke(
        self,
        context: AgentContext,
        *,
        tools: ToolGateway,
        deadline: float,
    ) -> ProviderResult: ...


class ProviderRegistry:
    """Thread-safe registry; the runtime never branches on provider names."""

    def __init__(self) -> None:
        self._providers: dict[str, Provider] = {}
        self._lock = threading.RLock()

    def register(self, provider: Provider, *, replace: bool = False) -> None:
        name = provider.name.strip()
        if not name:
            raise ValueError("provider name must not be empty")
        with self._lock:
            if name in self._providers and not replace:
                raise ValueError(f"provider already registered: {name}")
            self._providers[name] = provider

    def get(self, name: str) -> Provider:
        with self._lock:
            try:
                return self._providers[name]
            except KeyError as exc:
                raise KeyError(f"unknown provider: {name}") from exc

    def names(self) -> tuple[str, ...]:
        with self._lock:
            return tuple(sorted(self._providers))

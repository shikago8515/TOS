from __future__ import annotations

import ipaddress
import socket
from collections.abc import Callable
from typing import Any

import httpx

from .model_endpoint_security import is_permitted_model_address


AddressResolver = Callable[[str, int], list[str]]


def _resolve_addresses(host: str, port: int) -> list[str]:
    return list(
        dict.fromkeys(
            item[4][0]
            for item in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        )
    )


class _PinnedDnsTransport(httpx.BaseTransport):
    """Validate and pin one DNS result for the actual TCP connection.

    Configuration-time validation alone leaves a DNS-rebinding window. This
    transport resolves immediately before each request, rejects mixed/private
    answers, then gives the inner transport an IP URL while preserving Host and
    TLS SNI for the configured hostname.
    """

    def __init__(
        self,
        *,
        resolver: AddressResolver = _resolve_addresses,
        inner: httpx.BaseTransport | None = None,
    ) -> None:
        self._resolver = resolver
        self._inner = inner or httpx.HTTPTransport(retries=0, trust_env=False)

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        port = request.url.port
        local_host = host.rstrip(".").lower() in {"localhost", "127.0.0.1", "::1"}
        try:
            addresses = self._resolver(host, port)
        except OSError as exc:
            raise httpx.ConnectError("model endpoint host cannot be resolved", request=request) from exc
        if not addresses:
            raise httpx.ConnectError("model endpoint host cannot be resolved", request=request)
        normalized: list[str] = []
        for value in addresses:
            try:
                address = ipaddress.ip_address(value)
            except ValueError as exc:
                raise httpx.ConnectError("model endpoint returned an invalid address", request=request) from exc
            if not (
                is_permitted_model_address(
                    host=host,
                    scheme=request.url.scheme,
                    address=address,
                )
                or (local_host and address.is_loopback)
            ):
                raise httpx.ConnectError(
                    "model endpoint resolved to a non-public address", request=request
                )
            normalized.append(str(address))

        headers = request.headers.copy()
        headers["Host"] = request.url.netloc.decode("ascii")
        extensions = dict(request.extensions)
        extensions["sni_hostname"] = host
        pinned = httpx.Request(
            request.method,
            request.url.copy_with(host=normalized[0]),
            headers=headers,
            stream=request.stream,
            extensions=extensions,
        )
        return self._inner.handle_request(pinned)

    def close(self) -> None:
        self._inner.close()


def post_model_json(
    endpoint: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout_seconds: float,
    transport: httpx.BaseTransport | None = None,
) -> httpx.Response:
    """Send one model request without redirects or ambient proxy credentials."""

    with httpx.Client(
        transport=transport or _PinnedDnsTransport(),
        timeout=timeout_seconds,
        follow_redirects=False,
        trust_env=False,
    ) as client:
        return client.post(endpoint, headers=headers, json=payload)


def get_model_json(
    endpoint: str,
    *,
    headers: dict[str, str],
    timeout_seconds: float,
    transport: httpx.BaseTransport | None = None,
) -> httpx.Response:
    """Read one provider API without redirects or ambient proxy credentials."""

    with httpx.Client(
        transport=transport or _PinnedDnsTransport(),
        timeout=timeout_seconds,
        follow_redirects=False,
        trust_env=False,
    ) as client:
        return client.get(endpoint, headers=headers)

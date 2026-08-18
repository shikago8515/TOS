from __future__ import annotations

import ipaddress
import re
import socket
from collections.abc import Callable
from urllib.parse import urlsplit

from .contracts import ModelConfigSnapshot
from ..model_endpoint_security import is_permitted_model_address


class ModelConfigValidationError(ValueError):
    pass


AddressResolver = Callable[[str, int], list[str]]
MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")


def system_resolver(host: str, port: int) -> list[str]:
    return list({item[4][0] for item in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)})


def validate_snapshot(
    snapshot: ModelConfigSnapshot,
    *,
    environment: str,
    resolver: AddressResolver = system_resolver,
) -> ModelConfigSnapshot:
    endpoint = snapshot.endpoint.strip()
    model = snapshot.model.strip()
    api_key = snapshot.apiKey.strip()
    normalized = snapshot.model_copy(update={"endpoint": endpoint, "model": model, "apiKey": api_key})
    if normalized.provider == "rules":
        return normalized
    if not endpoint or not model:
        raise ModelConfigValidationError("endpoint and model are required for openai-compatible")
    if not MODEL_NAME.fullmatch(model):
        raise ModelConfigValidationError("model contains unsupported characters")
    if not api_key:
        raise ModelConfigValidationError("apiKey is required for openai-compatible")
    _validate_endpoint(endpoint, environment=environment, resolver=resolver)
    return normalized


def _validate_endpoint(endpoint: str, *, environment: str, resolver: AddressResolver) -> None:
    try:
        parsed = urlsplit(endpoint)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError as exc:
        raise ModelConfigValidationError("endpoint URL is invalid") from exc
    is_local_environment = environment.strip().lower() in {"local", "test", "testing"}
    if parsed.scheme not in ({"https", "http"} if is_local_environment else {"https"}):
        raise ModelConfigValidationError("endpoint must use HTTPS")
    if not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise ModelConfigValidationError("endpoint URL is invalid")
    host = parsed.hostname.rstrip(".").lower()
    if parsed.scheme == "http" and host not in {"localhost", "127.0.0.1", "::1"}:
        raise ModelConfigValidationError("HTTP is allowed only for localhost in local/test")
    if is_local_environment and host in {"localhost", "127.0.0.1", "::1"}:
        return
    try:
        literal = ipaddress.ip_address(host)
        addresses = [str(literal)]
    except ValueError:
        try:
            addresses = resolver(host, port)
        except OSError as exc:
            raise ModelConfigValidationError("endpoint host cannot be resolved") from exc
    if not addresses:
        raise ModelConfigValidationError("endpoint host cannot be resolved")
    for value in addresses:
        address = ipaddress.ip_address(value)
        if not is_permitted_model_address(
            host=host,
            scheme=parsed.scheme,
            address=address,
        ):
            raise ModelConfigValidationError("endpoint resolves to a non-public address")

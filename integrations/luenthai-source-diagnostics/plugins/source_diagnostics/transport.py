"""Hardened outbound pull transport for the Observer source-agent API."""

from __future__ import annotations

import ipaddress
import hashlib
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

import httpx


class TransportError(RuntimeError):
    pass


def _path_id(value: str) -> str:
    # urllib leaves dots unescaped even with safe="". Escape them explicitly
    # so opaque job ids such as ".." can never become path traversal segments.
    return quote(str(value), safe="").replace(".", "%2E")


def normalize_base_url(value: str) -> str:
    raw = str(value or "").strip().rstrip("/")
    parsed = urlsplit(raw)
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("base URL cannot contain credentials, query, or fragment")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("base URL requires a host")
    local = host == "localhost"
    try:
        local = local or ipaddress.ip_address(host).is_loopback
    except ValueError:
        pass
    if parsed.scheme != "https" and not (parsed.scheme == "http" and local):
        raise ValueError("production connections require HTTPS; HTTP is allowed only for localhost")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


class ObserverTransport:
    def __init__(self, base_url: str, token: str, timeout: float = 35.0, client: httpx.Client | None = None):
        self.base_url = normalize_base_url(base_url)
        self.token = token
        self._owned = client is None
        self.client = client or httpx.Client(
            timeout=httpx.Timeout(timeout, connect=10.0),
            follow_redirects=False,
            trust_env=False,
        )

    def close(self) -> None:
        if self._owned:
            self.client.close()

    def _request(self, method: str, path: str, **kwargs) -> Any:
        headers = {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}
        response = self.client.request(method, f"{self.base_url}{path}", headers=headers, **kwargs)
        if 300 <= response.status_code < 400:
            raise TransportError("Observer redirects are refused")
        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise TransportError(f"Observer returned HTTP {response.status_code}") from exc
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError as exc:
            raise TransportError("Observer returned non-JSON data") from exc

    def register(self, body: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/v1/source-agents/register", json=body)

    def poll(self, agent_id: str, wait_seconds: int = 25) -> dict[str, Any]:
        return self._request(
            "GET", "/v1/source-investigations/poll",
            params={"agentId": agent_id, "waitSeconds": min(max(0, wait_seconds), 30)},
        )

    def heartbeat(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        path = f"/v1/source-investigations/{_path_id(job_id)}/heartbeat"
        try:
            return self._request("POST", path, json=body)
        except TransportError as exc:
            # Older Observer builds accept only lease/status. Keep the agent
            # alive while dropping the optional progress envelope on 422.
            if "HTTP 422" not in str(exc) or "progress" not in body:
                raise
            fallback = {key: value for key, value in body.items() if key != "progress"}
            return self._request("POST", path, json=fallback)

    def complete(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        encoded = _path_id(job_id)
        return self._request("POST", f"/v1/source-investigations/{encoded}/complete", json=body)

    def download_evidence_file(
        self,
        job_id: str,
        file_id: str,
        *,
        agent_id: str,
        lease_id: str,
        destination: Path,
        max_bytes: int,
    ) -> dict[str, Any]:
        """Download one lease-authorized file without accepting server URLs.

        The path is constructed from opaque identifiers locally. Redirects,
        oversized bodies and non-success responses are rejected before the
        evidence extractor sees any bytes.
        """

        path = (
            f"/v1/source-investigations/{_path_id(job_id)}/evidence-files/"
            f"{_path_id(file_id)}/download"
        )
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/octet-stream",
            "X-LuenThai-Agent-Id": str(agent_id),
            "X-LuenThai-Job-Lease": str(lease_id),
        }
        total = 0
        digest = hashlib.sha256()
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            with self.client.stream(
                "GET", f"{self.base_url}{path}", headers=headers
            ) as response:
                if 300 <= response.status_code < 400:
                    raise TransportError("Observer redirects are refused")
                try:
                    response.raise_for_status()
                except httpx.HTTPStatusError as exc:
                    raise TransportError(
                        f"Observer returned HTTP {response.status_code}"
                    ) from exc
                content_length = response.headers.get("content-length")
                if content_length:
                    try:
                        if int(content_length) > max_bytes:
                            raise TransportError("Observer evidence file exceeds the local limit")
                    except ValueError as exc:
                        raise TransportError("Observer returned an invalid content length") from exc
                with destination.open("wb") as handle:
                    for chunk in response.iter_bytes(64 * 1024):
                        total += len(chunk)
                        if total > max_bytes:
                            raise TransportError("Observer evidence file exceeds the local limit")
                        handle.write(chunk)
                        digest.update(chunk)
                return {
                    "size": total,
                    "sha256": digest.hexdigest(),
                    "contentType": str(
                        response.headers.get("content-type")
                        or "application/octet-stream"
                    )[:128],
                }
        except Exception:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass
            raise

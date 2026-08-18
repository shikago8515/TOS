import json
import hashlib

import httpx
import pytest

from plugins.source_diagnostics.transport import ObserverTransport, TransportError, normalize_base_url


@pytest.mark.parametrize("value", ["http://example.com", "ftp://example.com", "https://user:pass@example.com"])
def test_production_base_url_policy_rejects_unsafe_values(value: str) -> None:
    with pytest.raises(ValueError):
        normalize_base_url(value)


def test_loopback_http_and_production_https_are_allowed() -> None:
    assert normalize_base_url("http://127.0.0.1:8080/") == "http://127.0.0.1:8080"
    assert normalize_base_url("http://localhost:8080/base/") == "http://localhost:8080/base"
    assert normalize_base_url("https://observer.example.com/") == "https://observer.example.com"


def test_redirects_are_refused() -> None:
    client = httpx.Client(
        transport=httpx.MockTransport(lambda _request: httpx.Response(307, headers={"location": "https://elsewhere.test"})),
        follow_redirects=False,
    )
    transport = ObserverTransport("https://observer.example.com", "token", client=client)

    with pytest.raises(TransportError, match="redirects are refused"):
        transport.register({"agentId": "agent"})


def test_heartbeat_retries_without_progress_for_older_observer() -> None:
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(422 if len(bodies) == 1 else 200, json={"ok": True})

    transport = ObserverTransport(
        "https://observer.example.com",
        "source-token",
        client=httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False),
    )
    result = transport.heartbeat(
        "job-1",
        {"agentId": "desktop-1", "leaseId": "lease-1", "progress": {"phase": "tool"}},
    )

    assert result == {"ok": True}
    assert "progress" in bodies[0]
    assert bodies[1] == {"agentId": "desktop-1", "leaseId": "lease-1"}


def test_opaque_job_id_cannot_escape_the_endpoint_path() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.raw_path.decode("ascii"))
        return httpx.Response(200, json={"ok": True})

    transport = ObserverTransport(
        "https://observer.example.com",
        "source-token",
        client=httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False),
    )
    transport.complete("../job?x=1", {"status": "completed"})

    assert paths == ["/v1/source-investigations/%2E%2E%2Fjob%3Fx%3D1/complete"]


def test_evidence_download_uses_fixed_path_lease_headers_and_hash(tmp_path) -> None:
    requests: list[httpx.Request] = []
    content = b"order,status\nA-1,failed\n"

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            content=content,
            headers={"content-type": "text/csv", "content-length": str(len(content))},
        )

    transport = ObserverTransport(
        "https://observer.example.com",
        "source-token",
        client=httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False),
    )
    destination = tmp_path / "opaque-file"
    result = transport.download_evidence_file(
        "job-1",
        "42",
        agent_id="desktop-1",
        lease_id="lease-1",
        destination=destination,
        max_bytes=1_024,
    )

    assert destination.read_bytes() == content
    assert result == {
        "size": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
        "contentType": "text/csv",
    }
    request = requests[0]
    assert request.url.path == "/v1/source-investigations/job-1/evidence-files/42/download"
    assert request.headers["x-luenthai-agent-id"] == "desktop-1"
    assert request.headers["x-luenthai-job-lease"] == "lease-1"


def test_evidence_download_deletes_partial_file_when_body_is_oversized(tmp_path) -> None:
    transport = ObserverTransport(
        "https://observer.example.com",
        "source-token",
        client=httpx.Client(
            transport=httpx.MockTransport(lambda _request: httpx.Response(200, content=b"x" * 20)),
            follow_redirects=False,
        ),
    )
    destination = tmp_path / "partial"

    with pytest.raises(TransportError, match="exceeds the local limit"):
        transport.download_evidence_file(
            "job-1", "42", agent_id="desktop-1", lease_id="lease-1",
            destination=destination, max_bytes=10,
        )

    assert not destination.exists()

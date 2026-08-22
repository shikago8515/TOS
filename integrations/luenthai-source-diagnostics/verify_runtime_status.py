"""Verify a running LuenThai Desktop source-diagnostics plugin safely.

The loopback dashboard token is read from the server-rendered HTML and used
only in memory. It is never printed or persisted.
"""

from __future__ import annotations

import argparse
import json
import re
from urllib.request import Request, urlopen


TOKEN_PATTERN = re.compile(
    r'window\.__HERMES_SESSION_TOKEN__\s*=\s*"([A-Za-z0-9_-]+)"'
)


def read_json(base_url: str, path: str, token: str) -> dict:
    request = Request(
        base_url.rstrip("/") + path,
        headers={"X-Hermes-Session-Token": token},
    )
    with urlopen(request, timeout=10) as response:
        value = json.load(response)
    if not isinstance(value, dict):
        raise RuntimeError(f"unexpected response from {path}")
    return value


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("base_url")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    with urlopen(base_url + "/", timeout=5) as response:
        html = response.read(2_000_000).decode("utf-8", errors="replace")
    match = TOKEN_PATTERN.search(html)
    if not match:
        raise RuntimeError("dashboard session token was not injected")
    token = match.group(1)
    status = read_json(base_url, "/api/plugins/source-diagnostics/status", token)
    connections = read_json(
        base_url, "/api/plugins/source-diagnostics/connections", token
    ).get("connections")
    connection_rows = connections if isinstance(connections, list) else []
    safe_states = {}
    for connection_id, value in (status.get("connections") or {}).items():
        state = value if isinstance(value, dict) else {}
        safe_states[str(connection_id)] = {
            "state": str(state.get("state") or ""),
            "error": str(state.get("error") or "")[:500],
            "lastCompletedAt": state.get("lastCompletedAt"),
        }
    safe = {
        "running": status.get("running") is True,
        "inflight": int(status.get("inflight") or 0),
        "configuredConnections": len(connection_rows),
        "enabledConnections": sum(
            1 for row in connection_rows if isinstance(row, dict) and row.get("enabled") is True
        ),
        "allTokensConfigured": all(
            row.get("hasToken") is True
            for row in connection_rows
            if isinstance(row, dict) and row.get("enabled") is True
        ),
        "connections": safe_states,
    }
    print(json.dumps(safe, ensure_ascii=False, indent=2))
    if not safe["running"] or safe["enabledConnections"] == 0:
        return 1
    if not safe["allTokensConfigured"]:
        return 1
    if any(item["state"] in {"degraded", "needs-token"} for item in safe_states.values()):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

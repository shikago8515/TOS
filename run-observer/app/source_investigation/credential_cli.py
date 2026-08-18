from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

from .credentials import SourceAgentCredentialClaims, issue_source_agent_credential


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Issue one least-privilege LuenThai Source Agent credential."
    )
    parser.add_argument("--agent-id", required=True)
    parser.add_argument("--source-system", required=True)
    parser.add_argument("--environment", required=True)
    parser.add_argument(
        "--scope-kind", required=True, choices=("tenant", "owner", "instance")
    )
    parser.add_argument("--scope-id", required=True)
    parser.add_argument(
        "--workspace",
        action="append",
        metavar="ALIAS=MODULE[,MODULE...]",
        help="Repeat for each repository alias. Wildcards and paths are not accepted.",
    )
    parser.add_argument(
        "--workspace-manifest",
        action="append",
        metavar="ALIAS=PATH",
        help=(
            "Read exact modules from a local TOS agent-capabilities.json. "
            "Repeat for each repository alias."
        ),
    )
    parser.add_argument("--ttl-seconds", type=_bounded_ttl, default=30 * 24 * 60 * 60)
    parser.add_argument(
        "--output",
        required=True,
        help="New file that receives the credential. Existing files are never overwritten.",
    )
    try:
        args = parser.parse_args(argv)
        workspaces = [_parse_workspace(value) for value in (args.workspace or [])]
        workspaces.extend(
            _parse_workspace_manifest(value)
            for value in (args.workspace_manifest or [])
        )
        if not workspaces:
            raise argparse.ArgumentTypeError(
                "at least one --workspace or --workspace-manifest is required"
            )
    except argparse.ArgumentTypeError as exc:
        parser.error(str(exc))

    signing_key = os.getenv("RUN_OBSERVER_SOURCE_AGENT_TOKEN", "").strip()
    if not signing_key:
        parser.error("RUN_OBSERVER_SOURCE_AGENT_TOKEN is not configured")

    issued_at = int(time.time())
    claims = SourceAgentCredentialClaims.model_validate(
        {
            "version": 1,
            "agentId": args.agent_id,
            "sourceSystem": args.source_system,
            "environment": args.environment,
            "scopeKind": args.scope_kind,
            "scopeId": args.scope_id,
            "workspaces": workspaces,
            "issuedAt": issued_at,
            "expiresAt": issued_at + args.ttl_seconds,
        }
    )
    credential = issue_source_agent_credential(signing_key, claims)
    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(credential)
            handle.write("\n")
    except BaseException:
        try:
            output.unlink(missing_ok=True)
        finally:
            raise
    print(f"Credential written to {output}; the signing key was not displayed.")
    return 0


def _parse_workspace(value: str) -> dict[str, object]:
    alias, separator, raw_modules = value.partition("=")
    modules = [item.strip() for item in raw_modules.split(",") if item.strip()]
    if not separator or not alias.strip() or not modules:
        raise argparse.ArgumentTypeError(
            "workspace must use ALIAS=MODULE[,MODULE...]"
        )
    return {"repoAlias": alias.strip(), "modules": modules}


def _parse_workspace_manifest(value: str) -> dict[str, object]:
    alias, separator, raw_path = value.partition("=")
    if not separator or not alias.strip() or not raw_path.strip():
        raise argparse.ArgumentTypeError(
            "workspace manifest must use ALIAS=PATH"
        )
    path = Path(raw_path).expanduser().resolve()
    try:
        if not path.is_file() or path.stat().st_size > 2 * 1024 * 1024:
            raise ValueError("manifest is missing or exceeds 2 MiB")
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, ValueError) as exc:
        raise argparse.ArgumentTypeError(
            f"unable to read workspace manifest: {path.name}"
        ) from exc
    capabilities = payload.get("capabilities") if isinstance(payload, dict) else None
    if not isinstance(capabilities, list):
        raise argparse.ArgumentTypeError(
            "workspace manifest must contain a capabilities array"
        )
    modules: list[str] = []
    seen: set[str] = set()
    for item in capabilities[:512]:
        module = str(item.get("module") or "").strip() if isinstance(item, dict) else ""
        key = module.casefold()
        if (
            module
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", module)
            and key not in seen
        ):
            seen.add(key)
            modules.append(module)
    if not modules:
        raise argparse.ArgumentTypeError(
            "workspace manifest contains no valid logical modules"
        )
    return {"repoAlias": alias.strip(), "modules": modules}


def _bounded_ttl(value: str) -> int:
    try:
        ttl = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("ttl must be an integer") from exc
    if not 300 <= ttl <= 90 * 24 * 60 * 60:
        raise argparse.ArgumentTypeError("ttl must be between 300 and 7776000 seconds")
    return ttl


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except FileExistsError as exc:
        print(f"Refusing to overwrite credential file: {exc.filename}", file=sys.stderr)
        raise SystemExit(2) from exc

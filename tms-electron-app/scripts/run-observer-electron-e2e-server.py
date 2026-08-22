from __future__ import annotations

import argparse
import os
import sys
import threading
import time
from dataclasses import replace
from pathlib import Path

import uvicorn
from fastapi import FastAPI


ROOT = Path(__file__).resolve().parents[2]
OBSERVER_ROOT = ROOT / "run-observer"
BACKEND_ROOT = ROOT / "tms-backend"


def build_apps(observer_port: int) -> tuple[FastAPI, FastAPI]:
    os.environ.update(
        {
            "RUN_OBSERVER_URL": f"http://127.0.0.1:{observer_port}",
            "RUN_OBSERVER_INGEST_TOKEN": "electron-e2e-ingest-token",
            "RUN_OBSERVER_INTERNAL_TOKEN": "electron-e2e-internal-token",
            "RUN_OBSERVER_SOURCE_SYSTEM": "tos",
            "RUN_OBSERVER_ENVIRONMENT": "desktop-e2e",
        }
    )

    sys.path.insert(0, str(OBSERVER_ROOT))
    from app.config import Settings
    from app.evidence_broker import EvidenceBroker
    from app.main import create_app
    from app.store import MemoryEventStore

    settings = replace(
        Settings.from_env(),
        environment="desktop-e2e",
        ingest_token="electron-e2e-ingest-token",
        internal_token="electron-e2e-internal-token",
        source_agent_token="",
        ingest_source_system="tos",
        analyzer_provider="rules",
        analyzer_workers=4,
        agent_runtime_concurrency=4,
        agent_runtime_scope_concurrency=1,
        agent_runtime_task_timeout_seconds=20.0,
        agent_runtime_max_attempts=1,
        agent_runtime_trace_path=":memory:",
    )
    observer_app = create_app(
        settings=settings,
        store=MemoryEventStore(),
        evidence_broker=EvidenceBroker(
            lease_seconds=0.5,
            request_ttl_seconds=30.0,
            response_ttl_seconds=30.0,
            registration_ttl_seconds=60.0,
        ),
    )

    sys.path.insert(0, str(BACKEND_ROOT))
    from api import run_observer_api
    from modules.run_observer_bridge.helper_evidence_bridge import HelperEvidenceBridge
    from utils.request_identity import (
        DataScope,
        require_admin_data_scope,
        require_portal_data_scope,
    )

    portal_scope = DataScope(
        tenant_id="tenant-electron-e2e",
        user_id="user-electron-e2e",
        username="electron-e2e",
        permissions=("tos.portal.use", "tos.admin.run-monitor"),
        visibility="tenant",
    )
    run_observer_api._require_owned_run = lambda run_id, scope: {  # type: ignore[assignment]
        "run_id": run_id,
        "module_id": "shipping",
        "automation_id": "shipping",
    }

    tos_app = FastAPI(title="TOS Run Observer Electron E2E")
    tos_app.include_router(run_observer_api.router, prefix="/api")
    tos_app.dependency_overrides[require_portal_data_scope] = lambda: portal_scope
    tos_app.dependency_overrides[require_admin_data_scope] = lambda: portal_scope

    @tos_app.get("/__e2e/state")
    async def e2e_state() -> dict[str, int | bool]:
        bridge = run_observer_api.helper_evidence_bridge
        return {
            "ok": True,
            "registrations": len(bridge._registrations),
            "pendingResponses": len(bridge._pending_responses),
        }

    @tos_app.post("/__e2e/reset-helper-bridge")
    async def reset_helper_bridge() -> dict[str, bool]:
        run_observer_api.helper_evidence_bridge = HelperEvidenceBridge(
            run_observer_api.bridge,
            registration_ttl_seconds=60.0,
            response_ttl_seconds=30.0,
        )
        return {"ok": True}

    return observer_app, tos_app


def serve(app: FastAPI, port: int) -> None:
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        access_log=False,
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--observer-port", type=int, required=True)
    parser.add_argument("--tos-port", type=int, required=True)
    args = parser.parse_args()
    observer_app, tos_app = build_apps(args.observer_port)
    observer_thread = threading.Thread(
        target=serve,
        args=(observer_app, args.observer_port),
        daemon=True,
        name="observer-e2e",
    )
    tos_thread = threading.Thread(
        target=serve,
        args=(tos_app, args.tos_port),
        daemon=True,
        name="tos-bridge-e2e",
    )
    observer_thread.start()
    tos_thread.start()
    print("E2E_SERVERS_STARTED", flush=True)
    while observer_thread.is_alive() and tos_thread.is_alive():
        time.sleep(0.25)


if __name__ == "__main__":
    main()

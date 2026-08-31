# -*- coding: utf-8 -*-
"""可信请求身份上下文契约测试。"""

from __future__ import annotations

import os
import sys
import unittest
from dataclasses import FrozenInstanceError
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.middleware.base import BaseHTTPMiddleware


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

import main  # noqa: E402
from utils.request_identity import (  # noqa: E402
    DataScope,
    LEGACY_LOCAL_IDENTITY,
    LEGACY_LOCAL_DATA_SCOPE,
    LOCAL_RUN_MONITOR_PROXY_SECRET_ENV,
    MAX_PERMISSION_COUNT,
    MAX_PERMISSION_CODE_LENGTH,
    MAX_ROLE_CODE_LENGTH,
    MAX_ROLE_COUNT,
    MAX_USERNAME_LENGTH,
    MAX_WORKSPACE_CODE_LENGTH,
    MAX_WORKSPACE_COUNT,
    UNTRUSTED_PROXY_IDENTITY,
    build_request_identity,
    current_request_data_scope,
    request_identity_middleware,
    require_admin_data_scope,
    require_portal_data_scope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
    require_workspace_data_scope,
    resolve_request_identity,
)


USER_ID = "9b37e26f-c98a-4f6e-850a-e2a21078306b"
TENANT_ID = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
PROXY_SECRET = "test-only-fastapi-proxy-secret"


def _request(
    headers: dict[str, str] | None = None,
    *,
    path: str = "/probe",
) -> Request:
    raw_headers = [
        (name.lower().encode("latin-1"), value.encode("latin-1"))
        for name, value in (headers or {}).items()
    ]
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": raw_headers,
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 8000),
        }
    )


def _trusted_headers(**overrides: str) -> dict[str, str]:
    headers = {
        "X-TOS-Proxy-Secret": PROXY_SECRET,
        "X-TOS-User-Id": USER_ID,
        "X-TOS-Tenant-Id": TENANT_ID,
        "X-TOS-Username": "alice",
        "X-TOS-Roles": "TOS_BUSINESS",
        "X-TOS-Permissions": "tos.portal.use",
        "X-TOS-Workspace-Codes": "jane,jessica",
    }
    headers.update(overrides)
    return headers


class RequestIdentityTests(unittest.TestCase):
    def test_server_mode_accepts_complete_identity_from_matching_proxy(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers()),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertTrue(identity.is_trusted)
        self.assertEqual(identity.user_id, USER_ID)
        self.assertEqual(identity.tenant_id, TENANT_ID)
        self.assertEqual(identity.username, "alice")
        self.assertEqual(identity.roles, ("TOS_BUSINESS",))
        self.assertEqual(identity.permissions, ("tos.portal.use",))
        self.assertEqual(identity.workspace_codes, ("jane", "jessica"))

    def test_forged_proxy_secret_discards_all_remote_identity_fields(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers(**{"X-TOS-Proxy-Secret": "forged"})),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)
        self.assertFalse(identity.is_trusted)
        self.assertIsNone(identity.user_id)
        self.assertIsNone(identity.tenant_id)
        self.assertIsNone(identity.username)

    def test_bad_user_uuid_is_not_partially_trusted(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers(**{"X-TOS-User-Id": "not-a-uuid"})),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)

    def test_missing_tenant_is_not_partially_trusted(self) -> None:
        headers = _trusted_headers()
        del headers["X-TOS-Tenant-Id"]

        identity = build_request_identity(
            _request(headers),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)

    def test_roles_and_permissions_are_trimmed_and_deduplicated_in_order(self) -> None:
        identity = build_request_identity(
            _request(
                _trusted_headers(
                    **{
                        "X-TOS-Roles": (
                            " TOS_BUSINESS,PLATFORM_ADMIN,TOS_BUSINESS,,PLATFORM_ADMIN "
                        ),
                        "X-TOS-Permissions": (
                            "tos.portal.use, cloud.drive.open, tos.portal.use"
                        ),
                    }
                )
            ),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertEqual(identity.roles, ("TOS_BUSINESS", "PLATFORM_ADMIN"))
        self.assertEqual(
            identity.permissions,
            ("tos.portal.use", "cloud.drive.open"),
        )

    def test_workspace_codes_are_normalized_and_deduplicated(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers(**{
                "X-TOS-Workspace-Codes": " Jane,jessica,JANE ",
            })),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertEqual(identity.workspace_codes, ("jane", "jessica"))

    def test_oversized_username_role_or_permission_fails_closed(self) -> None:
        oversized_headers = (
            {"X-TOS-Username": "u" * (MAX_USERNAME_LENGTH + 1)},
            {"X-TOS-Roles": "R" * (MAX_ROLE_CODE_LENGTH + 1)},
            {"X-TOS-Permissions": "p" * (MAX_PERMISSION_CODE_LENGTH + 1)},
            {"X-TOS-Workspace-Codes": "w" * (MAX_WORKSPACE_CODE_LENGTH + 1)},
        )

        for override in oversized_headers:
            with self.subTest(header=next(iter(override))):
                identity = build_request_identity(
                    _request(_trusted_headers(**override)),
                    identity_mode="server",
                    expected_proxy_secret=PROXY_SECRET,
                )
                self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)

    def test_excessive_role_or_permission_count_fails_closed(self) -> None:
        excessive_headers = (
            {
                "X-TOS-Roles": ",".join(
                    f"ROLE_{index}" for index in range(MAX_ROLE_COUNT + 1)
                )
            },
            {
                "X-TOS-Permissions": ",".join(
                    f"permission.{index}" for index in range(MAX_PERMISSION_COUNT + 1)
                )
            },
            {
                "X-TOS-Workspace-Codes": ",".join(
                    f"workspace-{index}" for index in range(MAX_WORKSPACE_COUNT + 1)
                )
            },
        )

        for override in excessive_headers:
            with self.subTest(header=next(iter(override))):
                identity = build_request_identity(
                    _request(_trusted_headers(**override)),
                    identity_mode="server",
                    expected_proxy_secret=PROXY_SECRET,
                )
                self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)

    def test_local_mode_ignores_even_complete_spoofed_remote_identity(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers()),
            identity_mode="local",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertIs(identity, LEGACY_LOCAL_IDENTITY)
        self.assertTrue(identity.is_legacy_local)
        self.assertEqual(identity.username, "legacy-local")
        self.assertEqual(identity.roles, ())
        self.assertEqual(identity.permissions, ())

    def test_server_mode_without_configured_secret_fails_closed(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers()),
            identity_mode="server",
            expected_proxy_secret=None,
        )

        self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)
        self.assertFalse(identity.is_legacy_local)

    def test_invalid_configured_mode_does_not_fall_back_to_local(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers()),
            identity_mode="production",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertIs(identity, UNTRUSTED_PROXY_IDENTITY)

    def test_environment_defaults_to_explicit_legacy_local_context(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            identity = resolve_request_identity(_request(_trusted_headers()))

        self.assertIs(identity, LEGACY_LOCAL_IDENTITY)

    def test_environment_server_mode_requires_matching_secret(self) -> None:
        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "server",
                "TOS_FASTAPI_PROXY_SECRET": PROXY_SECRET,
            },
            clear=True,
        ):
            identity = resolve_request_identity(_request(_trusted_headers()))

        self.assertTrue(identity.is_trusted)

    def test_local_run_monitor_gateway_accepts_only_matching_private_secret(self) -> None:
        request = _request(
            _trusted_headers(),
            path="/api/admin/run-observer/monitor/conversations",
        )
        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "local",
                LOCAL_RUN_MONITOR_PROXY_SECRET_ENV: PROXY_SECRET,
            },
            clear=True,
        ):
            identity = resolve_request_identity(request)

        self.assertTrue(identity.is_trusted)
        self.assertEqual(USER_ID, identity.user_id)
        self.assertEqual(TENANT_ID, identity.tenant_id)

        forged_request = _request(
            _trusted_headers(**{"X-TOS-Proxy-Secret": "forged"}),
            path="/api/admin/run-observer/monitor/conversations",
        )
        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "local",
                LOCAL_RUN_MONITOR_PROXY_SECRET_ENV: PROXY_SECRET,
            },
            clear=True,
        ):
            forged_identity = resolve_request_identity(forged_request)

        self.assertIs(UNTRUSTED_PROXY_IDENTITY, forged_identity)

    def test_local_run_monitor_gateway_does_not_change_other_local_routes(self) -> None:
        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "local",
                LOCAL_RUN_MONITOR_PROXY_SECRET_ENV: PROXY_SECRET,
            },
            clear=True,
        ):
            identity = resolve_request_identity(
                _request(
                    _trusted_headers(),
                    path="/api/automation/templates",
                )
            )

        self.assertIs(LEGACY_LOCAL_IDENTITY, identity)

        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "local",
                LOCAL_RUN_MONITOR_PROXY_SECRET_ENV: PROXY_SECRET,
            },
            clear=True,
        ):
            legacy_run_observer_identity = resolve_request_identity(
                _request(
                    _trusted_headers(),
                    path="/api/admin/run-observer/runs",
                )
            )

        self.assertIs(LEGACY_LOCAL_IDENTITY, legacy_run_observer_identity)

    def test_request_identity_is_immutable(self) -> None:
        identity = build_request_identity(
            _request(_trusted_headers()),
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        with self.assertRaises(FrozenInstanceError):
            identity.username = "mallory"  # type: ignore[misc]

    def test_trusted_portal_identity_becomes_tenant_scope(self) -> None:
        request = _request(_trusted_headers())
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        scope = require_portal_data_scope(request)

        self.assertEqual(scope.tenant_id, TENANT_ID)
        self.assertEqual(scope.user_id, USER_ID)
        self.assertEqual(scope.username, "alice")
        self.assertEqual(scope.visibility, "tenant")

    def test_owner_scope_is_an_immutable_narrowing(self) -> None:
        scope = DataScope(
            tenant_id=TENANT_ID,
            user_id=USER_ID,
            username="alice",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

        owner_scope = scope.for_owner_data()

        self.assertEqual(owner_scope.visibility, "owner")
        self.assertEqual(owner_scope.tenant_id, TENANT_ID)
        with self.assertRaises(FrozenInstanceError):
            owner_scope.user_id = "mallory"  # type: ignore[misc]

    def test_legacy_local_identity_becomes_explicit_unscoped_local_scope(self) -> None:
        request = _request(_trusted_headers())
        request.state.tos_identity = LEGACY_LOCAL_IDENTITY

        self.assertIs(require_portal_data_scope(request), LEGACY_LOCAL_DATA_SCOPE)

    def test_assigned_workspace_can_obtain_workspace_scope(self) -> None:
        request = _request(_trusted_headers())
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        scope = require_workspace_data_scope(request, "JANE")

        self.assertEqual(scope.visibility, "shared")
        self.assertEqual(scope.tenant_id, TENANT_ID)

    def test_platform_admin_can_use_workspace_without_explicit_assignment(self) -> None:
        request = _request(_trusted_headers(**{
            "X-TOS-Permissions": "tos.portal.use,iam.user.manage",
            "X-TOS-Workspace-Codes": "",
        }))
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        scope = require_workspace_data_scope(request, "jane")

        self.assertEqual(scope.visibility, "shared")
        self.assertEqual(scope.tenant_id, TENANT_ID)

    def test_unassigned_workspace_is_rejected_even_with_portal_permission(self) -> None:
        request = _request(_trusted_headers(**{
            "X-TOS-Workspace-Codes": "jessica",
        }))
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        with self.assertRaisesRegex(Exception, "未开通 jane 工作区") as raised:
            require_workspace_data_scope(request, "jane")

        self.assertEqual(getattr(raised.exception, "status_code", None), 403)

    def test_untrusted_server_identity_is_rejected(self) -> None:
        request = _request()
        request.state.tos_identity = UNTRUSTED_PROXY_IDENTITY

        with self.assertRaisesRegex(Exception, "请先登录") as raised:
            require_portal_data_scope(request)

        self.assertEqual(getattr(raised.exception, "status_code", None), 401)

    def test_cloud_only_identity_cannot_obtain_portal_scope(self) -> None:
        request = _request(
            _trusted_headers(**{"X-TOS-Permissions": "cloud.drive.open"})
        )
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        with self.assertRaisesRegex(Exception, "无权访问") as raised:
            require_portal_data_scope(request)

        self.assertEqual(getattr(raised.exception, "status_code", None), 403)

    def test_admin_permission_becomes_global_scope(self) -> None:
        request = _request(
            _trusted_headers(**{
                "X-TOS-Permissions": "tos.portal.use,iam.user.manage",
            })
        )
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        scope = require_admin_data_scope(request)

        self.assertEqual(scope.visibility, "global")
        self.assertTrue(scope.is_global)
        self.assertEqual(scope.username, "alice")

    def test_portal_user_cannot_obtain_admin_scope(self) -> None:
        request = _request(_trusted_headers())
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        with self.assertRaisesRegex(Exception, "无权管理下载中心") as raised:
            require_admin_data_scope(request)

        self.assertEqual(getattr(raised.exception, "status_code", None), 403)

    def test_monitor_view_permission_is_tenant_scoped_without_platform_admin(self) -> None:
        request = _request(_trusted_headers(**{
            "X-TOS-Permissions": "tos.portal.use,run.monitor.view",
        }))
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        scope = require_run_monitor_data_scope(request)

        self.assertEqual("tenant", scope.visibility)
        with self.assertRaisesRegex(Exception, "本机日志证据") as raised:
            require_run_evidence_data_scope(request)
        self.assertEqual(403, getattr(raised.exception, "status_code", None))

    def test_monitor_evidence_permission_is_independent_and_platform_admin_is_global(self) -> None:
        request = _request(_trusted_headers(**{
            "X-TOS-Permissions": (
                "tos.portal.use,iam.user.manage,run.monitor.view,"
                "run.monitor.evidence.read"
            ),
        }))
        request.state.tos_identity = build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=PROXY_SECRET,
        )

        self.assertTrue(require_run_monitor_data_scope(request).is_global)
        self.assertTrue(require_run_evidence_data_scope(request).is_global)


class RequestIdentityMiddlewareTests(unittest.TestCase):
    def test_main_registers_request_identity_middleware(self) -> None:
        dispatches = [
            middleware.kwargs.get("dispatch")
            for middleware in main.app.user_middleware
            if middleware.cls is BaseHTTPMiddleware
        ]

        self.assertIn(request_identity_middleware, dispatches)

    def test_middleware_attaches_context_without_blocking_existing_endpoint(self) -> None:
        probe_app = FastAPI()
        probe_app.middleware("http")(request_identity_middleware)

        @probe_app.get("/probe")
        async def probe(request: Request) -> dict[str, str | bool]:
            identity = request.state.tos_identity
            return {
                "source": identity.source,
                "trusted": identity.is_trusted,
            }

        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "server",
                "TOS_FASTAPI_PROXY_SECRET": PROXY_SECRET,
            },
            clear=True,
        ):
            response = TestClient(probe_app).get(
                "/probe",
                headers=_trusted_headers(**{"X-TOS-Proxy-Secret": "forged"}),
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"source": "untrusted_proxy", "trusted": False},
        )

    def test_middleware_exposes_trusted_scope_only_during_request(self) -> None:
        probe_app = FastAPI()
        probe_app.middleware("http")(request_identity_middleware)

        @probe_app.get("/probe")
        async def probe() -> dict[str, str]:
            scope = current_request_data_scope()
            assert scope is not None
            return {
                "tenantId": str(scope.tenant_id),
                "userId": str(scope.user_id),
                "username": scope.username,
            }

        with patch.dict(
            os.environ,
            {
                "TOS_FASTAPI_IDENTITY_MODE": "server",
                "TOS_FASTAPI_PROXY_SECRET": PROXY_SECRET,
            },
            clear=True,
        ):
            response = TestClient(probe_app).get("/probe", headers=_trusted_headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["tenantId"], TENANT_ID)
        self.assertEqual(response.json()["userId"], USER_ID)
        self.assertEqual(response.json()["username"], "alice")
        self.assertIsNone(current_request_data_scope())

    def test_local_run_monitor_gateway_rejects_direct_backend_bypass(self) -> None:
        probe_app = FastAPI()
        probe_app.middleware("http")(request_identity_middleware)

        @probe_app.get("/api/admin/run-observer/monitor/conversations")
        async def probe(request: Request) -> dict[str, str]:
            return {"source": request.state.tos_identity.source}

        environment = {
            "TOS_FASTAPI_IDENTITY_MODE": "local",
            LOCAL_RUN_MONITOR_PROXY_SECRET_ENV: PROXY_SECRET,
        }
        with patch.dict(os.environ, environment, clear=True):
            direct_response = TestClient(probe_app).get(
                "/api/admin/run-observer/monitor/conversations"
            )
            trusted_response = TestClient(probe_app).get(
                "/api/admin/run-observer/monitor/conversations",
                headers=_trusted_headers(),
            )
            unrelated_response = TestClient(probe_app).get(
                "/probe",
                headers=_trusted_headers(),
            )

        self.assertEqual(401, direct_response.status_code)
        self.assertEqual(
            "请通过已登录的本地 Web 页面访问 AI 智能监控。",
            direct_response.json()["detail"],
        )
        self.assertEqual(200, trusted_response.status_code)
        self.assertEqual("trusted_proxy", trusted_response.json()["source"])
        self.assertEqual(404, unrelated_response.status_code)


class NginxFastApiIdentityContractTests(unittest.TestCase):
    def test_nginx_overwrites_proxy_secret_from_private_variable(self) -> None:
        repo_root = Path(__file__).resolve().parents[2]
        include_path = repo_root / "deploy" / "tos-identity" / "nginx-fastapi-auth.inc.conf"
        nginx_config = include_path.read_text(encoding="utf-8")

        self.assertIn(
            "proxy_set_header X-TOS-Proxy-Secret $tos_fastapi_proxy_secret;",
            nginx_config,
        )
        self.assertNotIn("$http_x_tos_proxy_secret", nginx_config.lower())
        self.assertNotIn("__TOS_FASTAPI_PROXY_SECRET__", nginx_config)

    def test_nginx_forwards_only_authz_workspace_header_to_fastapi(self) -> None:
        repo_root = Path(__file__).resolve().parents[2]
        include_config = (
            repo_root / "deploy" / "tos-identity" / "nginx-fastapi-auth.inc.conf"
        ).read_text(encoding="utf-8")
        public_locations = (
            repo_root / "deploy" / "tos-identity" / "nginx-identity.locations.conf"
        ).read_text(encoding="utf-8")

        self.assertIn(
            "auth_request_set $tos_identity_workspace_codes "
            "$upstream_http_x_tos_workspace_codes;",
            include_config,
        )
        self.assertIn(
            "proxy_set_header X-TOS-Workspace-Codes $tos_identity_workspace_codes;",
            include_config,
        )
        self.assertNotIn("$http_x_tos_workspace_codes", include_config.lower())
        self.assertEqual(
            public_locations.count('proxy_set_header X-TOS-Workspace-Codes "";'),
            public_locations.count('proxy_set_header X-TOS-Permissions "";'),
        )


if __name__ == "__main__":
    unittest.main()

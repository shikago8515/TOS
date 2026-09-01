
# -*- coding: utf-8 -*-
"""
TMS Backend API
FastAPI Server
"""

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import uvicorn
from fastapi.concurrency import run_in_threadpool
from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from app_version import APP_VERSION

try:
    import pymysql
except Exception:  # pragma: no cover - optional runtime dependency guard
    pymysql = None

# 导入 API 路由
from api.jessca_api import router as jessca_router
from api.tos_agent_api import router as tos_agent_router
from api.tos_agent_api import shutdown_tos_agent_service, startup_tos_agent_service
from api.jessca_packing_goods_description_api import router as jessca_packing_goods_description_router
from api.sophia_tina_api import router as st_router
from api.jane_api import router as jane_router
from api.jane_finished_goods_merge_api import router as jane_finished_goods_merge_router
from api.jane_bom_compare_api import router as jane_bom_compare_router
from api.jane_bom_summary_api import router as jane_bom_summary_router
from api.jane_outbound_compare_api import router as jane_outbound_compare_router
from api.eric_api import router as eric_router
from api.jason_result_set_excel_api import router as jason_result_set_excel_router
from api.it_invoice_pdf_reorder_api import compat_router as it_invoice_pdf_reorder_compat_router
from api.it_invoice_pdf_reorder_api import legacy_router as it_invoice_pdf_reorder_legacy_router
from api.it_invoice_pdf_reorder_api import router as it_invoice_pdf_reorder_router
from api.automation_storage_api import (
    executor_router as automation_executor_storage_router,
    router as automation_storage_router,
)
from api.automation_workbook_preflight_api import router as automation_workbook_preflight_router
from api.inspection_report_storage_api import (
    executor_router as inspection_report_executor_storage_router,
    router as inspection_report_storage_router,
)
from api.ticket_owner_scheduler_api import router as ticket_owner_scheduler_router
from api.packing_list_dispatch_storage_api import router as packing_list_dispatch_storage_router
from api.sample_automation_pdf_api import router as sample_automation_pdf_router
from api.shipping_pdf_reconciliation_api import router as shipping_pdf_reconciliation_router
from api.process_history_api import router as process_history_router
from api.system_config_api import router as system_config_router
from api.release_updates_api import announcements_router as release_announcements_router
from api.release_updates_api import router as release_updates_router
from api.tms_finance_internal_reconciliation_api import router as tms_finance_internal_reconciliation_router
from api.tms_finance_work_sales_api import router as tms_finance_work_sales_router
from api.draft_packing_compare_api import router as draft_packing_compare_router
from api.iplex_dual_table_compare_api import router as iplex_dual_table_compare_router
from api.excel_template_mapper_api import router as excel_template_mapper_router
from api.task_queue_api import router as task_queue_router
from api.oc_master_data_api import router as oc_master_data_router
from api.oc_available_api import router as oc_available_router
from api.run_observer_api import (
    close_run_observer_bridge,
    report_backend_exception,
    report_backend_http_failure,
    router as run_observer_router,
    start_run_observer_bridge,
)
from api.delay_report_api import router as delay_report_router
from modules.download_center_service.api import router as download_center_router
from modules.download_center_service.cleanup_worker import (
    start_cleanup_worker,
    stop_cleanup_worker,
)
from modules.download_center_service.retention_worker import (
    start_retention_worker,
    stop_retention_worker,
)
from utils.credential_crypto import validate_credential_key
from utils.mysql_store import (
    close_mysql_connection_pools,
    ensure_schema,
    warm_mysql_connection_pool,
)
from utils.process_artifact_mirror import (
    start_process_artifact_mirror_worker,
    stop_process_artifact_mirror_worker,
)
from utils.process_history_outbox import (
    start_process_history_archive_worker,
    stop_process_history_archive_worker,
)
from utils.request_identity import request_identity_middleware


logger = logging.getLogger(__name__)


# 创建 FastAPI 应用
app = FastAPI(
    title="TMS Backend API",
    description="TMS 自动化工具后端 API 服务",
    version=APP_VERSION
)


async def validate_automation_credential_key_on_startup() -> None:
    start_run_observer_bridge()
    validate_credential_key()
    try:
        await run_in_threadpool(warm_mysql_connection_pool)
        await run_in_threadpool(ensure_schema)
    except Exception:
        # Keep the API process available so it can report a structured database error.
        # A later request can also rebuild the pool after transient startup failures.
        logger.exception("Failed to warm the MySQL connection pool during startup.")
    start_cleanup_worker()
    start_retention_worker()
    start_process_artifact_mirror_worker()
    start_process_history_archive_worker()


async def stop_download_center_cleanup_worker_on_shutdown() -> None:
    stop_process_history_archive_worker()
    stop_process_artifact_mirror_worker()
    stop_retention_worker()
    stop_cleanup_worker()
    await close_run_observer_bridge()
    close_mysql_connection_pools()


async def start_tos_agent_on_startup() -> None:
    startup_tos_agent_service()


async def stop_tos_agent_on_shutdown() -> None:
    shutdown_tos_agent_service()


@asynccontextmanager
async def application_lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """集中管理应用资源。"""

    await validate_automation_credential_key_on_startup()
    await start_tos_agent_on_startup()
    try:
        yield
    finally:
        await stop_tos_agent_on_shutdown()
        await stop_download_center_cleanup_worker_on_shutdown()


app.router.lifespan_context = application_lifespan

DEFAULT_CORS_ALLOW_ORIGINS = (
    "http://127.0.0.1:5174",
    "http://localhost:5174",
    "hermes-tos://index.html",
)


def resolve_cors_allow_origins(raw_value: str | None = None) -> list[str]:
    configured_value = raw_value if raw_value is not None else os.environ.get("TMS_CORS_ALLOW_ORIGINS")
    if not configured_value:
        return list(DEFAULT_CORS_ALLOW_ORIGINS)

    return [
        origin.strip()
        for origin in configured_value.split(",")
        if origin.strip()
    ]


# 添加 CORS 中间件
app.add_middleware(
    CORSMiddleware,
    allow_origins=resolve_cors_allow_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 先建立统一身份上下文；现有 API 将按迁移节奏逐步启用租户与权限校验。
app.middleware("http")(request_identity_middleware)


@app.middleware("http")
async def observe_backend_failures(request: Request, call_next):
    response = await call_next(request)
    if response.status_code >= 500:
        report_backend_http_failure(request, response.status_code)
    return response


def _mysql_operational_error_message(exc: Exception) -> str:
    text = str(exc)
    lowered = text.lower()
    if "1045" in text or "access denied" in lowered:
        return "数据库连接失败：MySQL 拒绝当前账号或密码，请检查 TOS 数据库配置。"
    if "timed out" in lowered or "timeout" in lowered or "connection refused" in lowered:
        return "数据库连接失败：无法访问 MySQL 服务，请检查服务器地址、端口和网络。"
    if "can't connect" in lowered or "cannot connect" in lowered:
        return "数据库连接失败：无法连接 MySQL 服务，请确认数据库服务已启动。"
    return "数据库连接失败：MySQL 暂时不可用，请稍后重试或检查数据库配置。"


if pymysql is not None:
    @app.exception_handler(pymysql.err.OperationalError)
    async def mysql_operational_error_handler(request: Request, exc: Exception):
        return JSONResponse(
            status_code=503,
            content={
                "ok": False,
                "success": False,
                "errorType": "mysql_operational_error",
                "message": _mysql_operational_error_message(exc),
                "detail": _mysql_operational_error_message(exc),
            },
        )


@app.exception_handler(RequestValidationError)
async def request_validation_error_handler(request: Request, exc: RequestValidationError):
    return await request_validation_exception_handler(request, exc)


@app.exception_handler(Exception)
async def unhandled_backend_error_handler(request: Request, exc: Exception):
    report_backend_exception(request, exc)
    logger.error(
        "Unhandled TOS backend request error",
        exc_info=(type(exc), exc, exc.__traceback__),
    )
    return JSONResponse(
        status_code=500,
        content={
            "ok": False,
            "success": False,
            "errorType": "internal_server_error",
            "message": "TOS 服务处理请求时发生错误，已记录并进入诊断队列。",
            "detail": "TOS 服务处理请求时发生错误，已记录并进入诊断队列。",
        },
    )

# 注册路由
app.include_router(jessca_router, prefix="/api")
app.include_router(tos_agent_router, prefix="/api")
app.include_router(jessca_packing_goods_description_router, prefix="/api")
app.include_router(st_router, prefix="/api")
app.include_router(jane_router, prefix="/api")
app.include_router(jane_finished_goods_merge_router, prefix="/api")
app.include_router(jane_bom_summary_router, prefix="/api")
app.include_router(jane_bom_compare_router, prefix="/api")
app.include_router(jane_outbound_compare_router, prefix="/api")
app.include_router(eric_router, prefix="/api")
app.include_router(jason_result_set_excel_router, prefix="/api")
app.include_router(it_invoice_pdf_reorder_router, prefix="/api")
app.include_router(it_invoice_pdf_reorder_compat_router, prefix="/api")
app.include_router(it_invoice_pdf_reorder_legacy_router, prefix="/api")
# Register module-specific automation storage routes before the generic
# ``/automation/{shipping_automation_id}/...`` routes. Starlette resolves
# matching routes in registration order, so putting the generic router first
# makes requests such as Inspection Report date/manual batches hit the Shipping
# endpoint and incorrectly require an Excel ``source_file``.
app.include_router(inspection_report_storage_router, prefix="/api")
app.include_router(ticket_owner_scheduler_router, prefix="/api")
app.include_router(packing_list_dispatch_storage_router, prefix="/api")
app.include_router(sample_automation_pdf_router, prefix="/api")
app.include_router(shipping_pdf_reconciliation_router, prefix="/api")
app.include_router(inspection_report_executor_storage_router, prefix="/api")
app.include_router(automation_executor_storage_router, prefix="/api")
app.include_router(automation_workbook_preflight_router, prefix="/api")
app.include_router(automation_storage_router, prefix="/api")
app.include_router(process_history_router, prefix="/api")
app.include_router(system_config_router, prefix="/api")
app.include_router(release_updates_router, prefix="/api")
app.include_router(release_announcements_router, prefix="/api")
app.include_router(tms_finance_internal_reconciliation_router, prefix="/api")
app.include_router(tms_finance_work_sales_router, prefix="/api")
app.include_router(draft_packing_compare_router, prefix="/api")
app.include_router(iplex_dual_table_compare_router, prefix="/api")
app.include_router(excel_template_mapper_router, prefix="/api")
app.include_router(task_queue_router, prefix="/api")
app.include_router(oc_master_data_router, prefix="/api")
app.include_router(oc_available_router, prefix="/api")
app.include_router(delay_report_router, prefix="/api")
app.include_router(download_center_router, prefix="/api")
app.include_router(run_observer_router, prefix="/api")


# 根路径
@app.get("/")
async def root():
    return {
        "message": "TMS Backend API is running",
        "version": APP_VERSION,
        "docs": "/docs"
    }


# 健康检查
@app.get("/health")
async def health_check():
    return {"status": "ok"}


# 启动服务器
if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host="127.0.0.1",
        port=int(os.environ.get("TOS_BACKEND_PORT", "8000")),
        reload=False
    )

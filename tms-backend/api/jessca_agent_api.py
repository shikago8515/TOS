from __future__ import annotations

import logging
from functools import lru_cache

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from modules.jessca_agent.config import AgentConfigurationError, AgentDisabledError
from modules.jessca_agent.ollama_gateway import ModelUnavailableError
from modules.jessca_agent.planner import PlanValidationError
from modules.jessca_agent.schemas import (
    AgentHealthResponse,
    ConfirmRunRequest,
    PlanResponse,
    PublicAgentRun,
)
from modules.jessca_agent.service import (
    AgentExecutionBoundaryError,
    AgentRunValidationError,
    JesscaAgentService,
    build_jessca_agent_service,
)
from modules.jessca_agent.store import (
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    RunNotFoundError,
    StalePlanError,
)


router = APIRouter(prefix="/agent/jessca", tags=["Jessca Agent PoC"])
logger = logging.getLogger(__name__)
_INTERNAL_ERROR_MESSAGE = "Jessca Agent 本地服务暂时不可用，请稍后重试。"


@lru_cache(maxsize=1)
def _cached_service() -> JesscaAgentService:
    return build_jessca_agent_service()


service_factory = _cached_service
_started_service: JesscaAgentService | None = None


def startup_jessca_agent_service() -> None:
    """应用启动时恢复已确认但未完成的运行；禁用状态不创建任何运行时文件。"""

    global _started_service
    try:
        service = service_factory()
    except (AgentDisabledError, AgentConfigurationError):
        logger.info("Jessca Agent startup skipped code=feature_disabled")
        return
    except Exception:
        logger.error("Jessca Agent startup failed code=service_unavailable")
        return
    try:
        service.recover_interrupted_runs()
    except Exception:
        logger.error("Jessca Agent startup failed code=recovery_failed")
        service.close()
        _cached_service.cache_clear()
        return
    _started_service = service


def shutdown_jessca_agent_service() -> None:
    global _started_service
    if _started_service is not None:
        _started_service.close()
    _started_service = None
    _cached_service.cache_clear()


@router.get("/health", response_model=AgentHealthResponse)
def health() -> AgentHealthResponse:
    return _invoke(lambda service: service.health())


@router.post("/runs", response_model=PublicAgentRun)
async def create_run(
    goal: str = Form(..., min_length=1, max_length=2000),
    invoices: list[UploadFile] | None = File(None),
    reference_file: list[UploadFile] | None = File(None),
    tc_invoice_files: list[UploadFile] | None = File(None),
) -> PublicAgentRun:
    uploads = (*tuple(invoices or ()), *tuple(reference_file or ()), *tuple(tc_invoice_files or ()))
    try:
        return _invoke(
            lambda service: service.create_run(goal, invoices, reference_file, tc_invoice_files)
        )
    finally:
        for upload in uploads:
            await upload.close()


@router.post("/runs/{run_id}/plan", response_model=PlanResponse, response_model_exclude_none=True)
def plan_run(run_id: str) -> PlanResponse:
    return _invoke(lambda service: service.plan_run(run_id))


@router.get("/runs/{run_id}", response_model=PublicAgentRun)
def get_run(run_id: str) -> PublicAgentRun:
    return _invoke(lambda service: service.get_run(run_id))


@router.get("/runs/{run_id}/download")
def download_run_result(run_id: str) -> FileResponse:
    output_path = _invoke(lambda service: service.get_result_download_path(run_id))
    return FileResponse(
        output_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=output_path.name,
    )


@router.post("/runs/{run_id}/confirm", response_model=PublicAgentRun)
def confirm_run(run_id: str, request: ConfirmRunRequest) -> PublicAgentRun:
    return _invoke(lambda service: service.confirm_run(run_id, request))


@router.post("/runs/{run_id}/cancel", response_model=PublicAgentRun)
def cancel_run(run_id: str) -> PublicAgentRun:
    return _invoke(lambda service: service.cancel_run(run_id))


def _invoke(callback):
    try:
        return callback(service_factory())
    except RunNotFoundError as error:
        raise HTTPException(status_code=404, detail="运行记录不存在。") from error
    except (AgentDisabledError, AgentConfigurationError, ModelUnavailableError, PlanValidationError) as error:
        raise HTTPException(status_code=503, detail="Jessca Agent 当前不可用，请稍后重试。") from error
    except (AgentRunValidationError, AgentExecutionBoundaryError) as error:
        raise HTTPException(status_code=400, detail="请求参数无效。") from error
    except (StalePlanError, InvalidConfirmationTokenError, InvalidStateTransitionError) as error:
        raise HTTPException(status_code=409, detail="运行状态或确认信息已过期。") from error
    except HTTPException:
        raise
    except Exception as error:
        logger.error("Jessca Agent API request failed code=internal_error")
        raise HTTPException(status_code=500, detail=_INTERNAL_ERROR_MESSAGE) from error

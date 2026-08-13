from __future__ import annotations

import logging
from functools import lru_cache

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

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


@router.get("/health", response_model=AgentHealthResponse)
def health() -> AgentHealthResponse:
    return _invoke(lambda service: service.health())


@router.post("/runs", response_model=PublicAgentRun)
async def create_run(
    goal: str = Form(..., min_length=1, max_length=2000),
    invoices: list[UploadFile] | None = File(None),
    reference_file: UploadFile | None = File(None),
    tc_invoice_files: list[UploadFile] | None = File(None),
) -> PublicAgentRun:
    return _invoke(
        lambda service: service.create_run(goal, invoices, reference_file, tc_invoice_files)
    )


@router.post("/runs/{run_id}/plan", response_model=PlanResponse, response_model_exclude_none=True)
def plan_run(run_id: str) -> PlanResponse:
    return _invoke(lambda service: service.plan_run(run_id))


@router.get("/runs/{run_id}", response_model=PublicAgentRun)
def get_run(run_id: str) -> PublicAgentRun:
    return _invoke(lambda service: service.get_run(run_id))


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
        logger.exception("Jessca Agent API request failed")
        raise HTTPException(status_code=500, detail=_INTERNAL_ERROR_MESSAGE) from error

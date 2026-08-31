from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.concurrency import run_in_threadpool

from agent_runtime import (
    AgentRuntime,
    CircuitBreakerConfig,
    ProviderRegistry,
    RetryPolicy,
    RuntimeConfig,
    RuntimeStore,
    SQLiteRuntimeStore,
    ContextBuilder,
    EvidenceCompactor,
)

from .agent_provider import AnalyzerAgentProvider, IncidentAgentProvider
from .api import build_router
from .config import Settings
from .service import ObserverService
from .store import EventStore, MemoryEventStore, MySqlEventStore
from .evidence_broker import EvidenceBroker
from .durable_evidence import (
    DurableEvidenceBroker,
    MemoryDurableEvidenceRepository,
    MySqlDurableEvidenceRepository,
)
from .read_tools import build_read_tool_registry
from .global_monitor import GlobalMonitorService, register_global_monitor_tools
from .monitor_conversations import (
    MemoryMonitorConversationRepository,
    MonitorConversationRepository,
    MonitorConversationService,
    MySqlMonitorConversationRepository,
)
from .monitor_turn_stream import (
    MonitorConversationTurnProvider,
    MonitorTurnRunService,
)
from .model_config import (
    AnalyzerManager,
    DynamicAnalyzer,
    DynamicIncidentAnalyzer,
    MemoryModelConfigRepository,
    ModelConfigService,
    MySqlModelConfigRepository,
)
from .model_config.contracts import ModelConfigSnapshot
from .model_config.repository import ModelConfigRepository
from .knowledge import (
    KnowledgeRepository,
    KnowledgeService,
    MemoryKnowledgeRepository,
    MySqlKnowledgeRepository,
    build_knowledge_router,
)
from .source_investigation import (
    AnalysisInvestigationProjector,
    MemorySourceInvestigationRepository,
    MySqlSourceInvestigationRepository,
    SourceInvestigationBroker,
    SourceInvestigationRepository,
    build_source_investigation_router,
)


def create_app(
    *,
    settings: Settings | None = None,
    store: EventStore | None = None,
    runtime_store: RuntimeStore | None = None,
    evidence_broker: EvidenceBroker | DurableEvidenceBroker | None = None,
    model_config_repository: ModelConfigRepository | None = None,
    knowledge_repository: KnowledgeRepository | None = None,
    source_investigation_repository: SourceInvestigationRepository | None = None,
    monitor_conversation_repository: MonitorConversationRepository | None = None,
) -> FastAPI:
    resolved_settings = settings or Settings.from_env()
    resolved_store = store or MySqlEventStore(
        resolved_settings, pool_size=resolved_settings.mysql_pool_size
    )
    initial_provider = (
        "openai-compatible"
        if resolved_settings.analyzer_provider in {"http", "openai-compatible"}
        else "rules"
    )
    initial_model_config = ModelConfigSnapshot(
        provider=initial_provider,
        endpoint=resolved_settings.analyzer_endpoint,
        apiKey=resolved_settings.analyzer_api_key,
        model=resolved_settings.analyzer_model,
        timeoutSeconds=resolved_settings.analyzer_timeout_seconds,
    )
    analyzer_manager = AnalyzerManager(initial_model_config)
    analyzer = DynamicAnalyzer(analyzer_manager)
    incident_analyzer = DynamicIncidentAnalyzer(analyzer_manager)
    resolved_model_config_repository = model_config_repository or (
        MemoryModelConfigRepository()
        if isinstance(resolved_store, MemoryEventStore)
        else MySqlModelConfigRepository(resolved_settings)
    )
    model_config_service = ModelConfigService(
        resolved_model_config_repository,
        analyzer_manager,
        encryption_key=resolved_settings.config_encryption_key,
        environment=resolved_settings.environment,
    )
    resolved_knowledge_repository = knowledge_repository or (
        MemoryKnowledgeRepository()
        if isinstance(resolved_store, MemoryEventStore)
        else MySqlKnowledgeRepository(resolved_settings)
    )
    knowledge_service = KnowledgeService(resolved_knowledge_repository)
    providers = ProviderRegistry()
    analyzer_provider = AnalyzerAgentProvider(analyzer)
    incident_provider = IncidentAgentProvider(incident_analyzer)
    providers.register(analyzer_provider)
    providers.register(incident_provider)
    resolved_evidence_broker = evidence_broker or DurableEvidenceBroker(
        (
            MemoryDurableEvidenceRepository()
            if isinstance(resolved_store, MemoryEventStore)
            else MySqlDurableEvidenceRepository(resolved_settings)
        ),
        investigation_budget_bytes=resolved_settings.incident_investigation_total_bytes,
        request_ttl_seconds=resolved_settings.helper_evidence_request_ttl_seconds,
        lease_seconds=resolved_settings.helper_evidence_lease_seconds,
        attachment_lease_seconds=(
            resolved_settings.helper_evidence_attachment_lease_seconds
        ),
        response_ttl_seconds=resolved_settings.helper_evidence_response_ttl_seconds,
        terminal_retention_seconds=(
            resolved_settings.helper_evidence_terminal_retention_days * 86_400
        ),
        registration_retention_seconds=(
            resolved_settings.helper_evidence_registration_retention_days * 86_400
        ),
        cleanup_interval_seconds=(
            resolved_settings.helper_evidence_cleanup_interval_seconds
        ),
    )
    global_monitor_service = GlobalMonitorService(
        resolved_store,
        resolved_evidence_broker,
    )
    resolved_monitor_conversation_repository = monitor_conversation_repository or (
        MemoryMonitorConversationRepository()
        if isinstance(resolved_store, MemoryEventStore)
        else MySqlMonitorConversationRepository(resolved_settings)
    )
    monitor_conversation_service = MonitorConversationService(
        resolved_monitor_conversation_repository,
        global_monitor_service,
        analyzer,
    )
    read_tools = build_read_tool_registry(resolved_evidence_broker)
    register_global_monitor_tools(read_tools, global_monitor_service)
    agent_runtime = AgentRuntime(
        providers,
        runtime_store or SQLiteRuntimeStore(resolved_settings.agent_runtime_trace_path),
        tools=read_tools,
        config=RuntimeConfig(
            max_concurrency=resolved_settings.agent_runtime_concurrency,
            max_pending=resolved_settings.agent_runtime_max_pending,
            per_scope_concurrency=resolved_settings.agent_runtime_scope_concurrency,
            retry=RetryPolicy(
                base_delay_seconds=resolved_settings.agent_runtime_retry_base_seconds,
                max_delay_seconds=resolved_settings.agent_runtime_retry_max_seconds,
            ),
            circuit_breaker=CircuitBreakerConfig(
                failure_threshold=resolved_settings.agent_runtime_circuit_failures,
                recovery_timeout_seconds=resolved_settings.agent_runtime_circuit_recovery_seconds,
            ),
        ),
        context_builder=ContextBuilder(
            EvidenceCompactor(
                max_total_bytes=resolved_settings.incident_investigation_total_bytes,
                max_item_bytes=resolved_settings.incident_evidence_fragment_bytes,
            )
        ),
    )
    providers.register(
        MonitorConversationTurnProvider(
            monitor_conversation_service,
            agent_runtime.store.append_event,
        )
    )
    monitor_turn_run_service = MonitorTurnRunService(
        agent_runtime,
        timeout_seconds=resolved_settings.monitor_turn_timeout_seconds,
    )
    service = ObserverService(
        resolved_store,
        analyzer,
        diagnostic_retention_days=resolved_settings.diagnostic_retention_days,
        analyzer_workers=resolved_settings.analyzer_workers,
        agent_runtime=agent_runtime,
        agent_provider_name=analyzer_provider.name,
        incident_analyzer=incident_analyzer,
        incident_agent_provider_name=incident_provider.name,
        incident_analysis_cooldown_seconds=resolved_settings.incident_analysis_cooldown_seconds,
        incident_rate_per_minute=resolved_settings.incident_rate_per_minute,
        incident_rate_burst=resolved_settings.incident_rate_burst,
        incident_investigation_total_bytes=resolved_settings.incident_investigation_total_bytes,
        agent_task_timeout_seconds=resolved_settings.agent_runtime_task_timeout_seconds,
        agent_max_attempts=resolved_settings.agent_runtime_max_attempts,
        knowledge_candidate_sink=knowledge_service,
        retention_cleanup_interval_seconds=(
            resolved_settings.helper_evidence_cleanup_interval_seconds
        ),
    )
    resolved_source_investigation_repository = source_investigation_repository or (
        MemorySourceInvestigationRepository()
        if isinstance(resolved_store, MemoryEventStore)
        else MySqlSourceInvestigationRepository(resolved_settings)
    )
    source_investigation_broker = SourceInvestigationBroker(
        resolved_source_investigation_repository,
        lease_seconds=resolved_settings.source_agent_lease_seconds,
        registration_ttl_seconds=resolved_settings.source_agent_registration_ttl_seconds,
        poll_max_wait_seconds=resolved_settings.source_agent_poll_max_wait_seconds,
        max_attempts=resolved_settings.source_agent_max_attempts,
        publish=service.hub.publish,
    )
    source_investigation_projector = AnalysisInvestigationProjector(
        service,
        source_investigation_broker,
        reconcile_interval_seconds=(
            resolved_settings.source_investigation_reconcile_seconds
        ),
        reconcile_batch_size=(
            resolved_settings.source_investigation_reconcile_batch_size
        ),
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        resolved_settings.validate_runtime_secrets()
        service_started = False
        projector_started = False
        evidence_started = False
        try:
            await run_in_threadpool(resolved_store.initialize)
            await run_in_threadpool(
                resolved_monitor_conversation_repository.initialize
            )
            if hasattr(resolved_evidence_broker, "initialize"):
                await run_in_threadpool(resolved_evidence_broker.initialize)
            if hasattr(resolved_evidence_broker, "start"):
                await run_in_threadpool(resolved_evidence_broker.start)
                evidence_started = True
            await run_in_threadpool(resolved_source_investigation_repository.initialize)
            await run_in_threadpool(knowledge_service.initialize)
            await run_in_threadpool(model_config_service.start)
            await run_in_threadpool(service.start, initialize_store=False)
            service_started = True
            if resolved_settings.source_agent_token:
                await run_in_threadpool(source_investigation_projector.start)
                projector_started = True
            yield
        finally:
            if projector_started:
                await run_in_threadpool(source_investigation_projector.close)
            await run_in_threadpool(model_config_service.close)
            await run_in_threadpool(knowledge_service.close)
            await run_in_threadpool(resolved_source_investigation_repository.close)
            if evidence_started and hasattr(resolved_evidence_broker, "close"):
                await run_in_threadpool(resolved_evidence_broker.close)
            await run_in_threadpool(resolved_monitor_conversation_repository.close)
            if service_started:
                await run_in_threadpool(service.close)
            else:
                await run_in_threadpool(resolved_store.close)

    application = FastAPI(
        title="Run Observer",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        lifespan=lifespan,
    )
    application.state.observer_service = service
    application.state.observer_settings = resolved_settings
    application.state.evidence_broker = resolved_evidence_broker
    application.state.model_config_service = model_config_service
    application.state.knowledge_service = knowledge_service
    application.state.source_investigation_broker = source_investigation_broker
    application.state.source_investigation_projector = source_investigation_projector
    application.state.global_monitor_service = global_monitor_service
    application.state.monitor_conversation_service = monitor_conversation_service
    application.state.monitor_turn_run_service = monitor_turn_run_service
    application.include_router(
        build_router(
            resolved_settings,
            service,
            resolved_evidence_broker,
            model_config_service,
            global_monitor_service,
            monitor_conversation_service,
            monitor_turn_run_service,
        )
    )
    application.include_router(build_knowledge_router(resolved_settings, knowledge_service))
    application.include_router(
        build_source_investigation_router(
            resolved_settings,
            source_investigation_broker,
            source_investigation_projector,
        )
    )
    return application


app = create_app()

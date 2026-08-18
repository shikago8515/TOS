"""LuenThai source diagnostics plugin with isolated review/execution tools.

Normal review sessions select only ``source_diagnostics`` (three read-only
tools). The separate, explicitly approved worker selects only
``source_diagnostics_execution``. Neither toolset is enabled in normal Hermes
sessions.
"""

from __future__ import annotations

# The general plugin loader imports this package under a synthetic
# ``hermes_plugins.*`` name, while the dashboard API imports the backend as
# ``plugins.source_diagnostics``.  Register the canonical handlers whenever
# that bundled package is importable so both surfaces share one ContextVar.
# Standalone installations that do not expose the bundled namespace retain
# the normal package-relative fallback.
try:
    from plugins.source_diagnostics.tools import (
        READ_SCHEMA,
        SEARCH_SCHEMA,
        SYMBOLS_SCHEMA,
        read_source,
        search_source,
        source_symbols,
    )
except ImportError:  # pragma: no cover - standalone plugin packaging
    from .tools import (
        READ_SCHEMA,
        SEARCH_SCHEMA,
        SYMBOLS_SCHEMA,
        read_source,
        search_source,
        source_symbols,
    )

try:
    from plugins.source_diagnostics.execution_tools import (
        EXEC_READ_SCHEMA,
        EXEC_REPLACE_SCHEMA,
        EXEC_SEARCH_SCHEMA,
        EXEC_VERIFY_SCHEMA,
        EXEC_WRITE_SCHEMA,
        execution_read,
        execution_replace,
        execution_search,
        execution_verify,
        execution_write,
    )
except ImportError:  # pragma: no cover - standalone plugin packaging
    from .execution_tools import (
        EXEC_READ_SCHEMA,
        EXEC_REPLACE_SCHEMA,
        EXEC_SEARCH_SCHEMA,
        EXEC_VERIFY_SCHEMA,
        EXEC_WRITE_SCHEMA,
        execution_read,
        execution_replace,
        execution_search,
        execution_verify,
        execution_write,
    )


def register(ctx) -> None:
    ctx.register_tool(
        name="source_diagnostics_search",
        toolset="source_diagnostics",
        schema=SEARCH_SCHEMA,
        handler=search_source,
        description="Search an allowlisted source workspace without shell access.",
    )
    ctx.register_tool(
        name="source_diagnostics_read",
        toolset="source_diagnostics",
        schema=READ_SCHEMA,
        handler=read_source,
        description="Read bounded lines from an allowlisted source file.",
    )
    ctx.register_tool(
        name="source_diagnostics_symbols",
        toolset="source_diagnostics",
        schema=SYMBOLS_SCHEMA,
        handler=source_symbols,
        description="List symbols from an allowlisted source file.",
    )
    ctx.register_tool(
        name="source_diagnostics_exec_search",
        toolset="source_diagnostics_execution",
        schema=EXEC_SEARCH_SCHEMA,
        handler=execution_search,
        description="Search source inside one explicitly approved workspace.",
    )
    ctx.register_tool(
        name="source_diagnostics_exec_read",
        toolset="source_diagnostics_execution",
        schema=EXEC_READ_SCHEMA,
        handler=execution_read,
        description="Read and hash one source file before an approved edit.",
    )
    ctx.register_tool(
        name="source_diagnostics_exec_write",
        toolset="source_diagnostics_execution",
        schema=EXEC_WRITE_SCHEMA,
        handler=execution_write,
        description="Write one approved-workspace source file; deletion is unsupported.",
    )
    ctx.register_tool(
        name="source_diagnostics_exec_replace",
        toolset="source_diagnostics_execution",
        schema=EXEC_REPLACE_SCHEMA,
        handler=execution_replace,
        description="Apply a hash-guarded exact replacement in an approved source file.",
    )
    ctx.register_tool(
        name="source_diagnostics_exec_verify",
        toolset="source_diagnostics_execution",
        schema=EXEC_VERIFY_SCHEMA,
        handler=execution_verify,
        description="Run a shell-free allowlisted verification command in an approved workspace.",
    )


def ensure_internal_tools_registered() -> None:
    """Register both private toolsets for the plugin-owned worker processes.

    Hermes plugins are operator opt-in for normal chat sessions. Source
    diagnostics is a bundled background subsystem and starts its own AIAgent
    with an explicit toolset, so it must not depend on the user's normal-chat
    plugin allowlist. Registering here does not expose either toolset to other
    agents; AIAgent still filters them by ``enabled_toolsets``.
    """

    from tools.registry import registry

    definitions = (
        ("source_diagnostics_search", "source_diagnostics", SEARCH_SCHEMA, search_source),
        ("source_diagnostics_read", "source_diagnostics", READ_SCHEMA, read_source),
        ("source_diagnostics_symbols", "source_diagnostics", SYMBOLS_SCHEMA, source_symbols),
        ("source_diagnostics_exec_search", "source_diagnostics_execution", EXEC_SEARCH_SCHEMA, execution_search),
        ("source_diagnostics_exec_read", "source_diagnostics_execution", EXEC_READ_SCHEMA, execution_read),
        ("source_diagnostics_exec_write", "source_diagnostics_execution", EXEC_WRITE_SCHEMA, execution_write),
        ("source_diagnostics_exec_replace", "source_diagnostics_execution", EXEC_REPLACE_SCHEMA, execution_replace),
        ("source_diagnostics_exec_verify", "source_diagnostics_execution", EXEC_VERIFY_SCHEMA, execution_verify),
    )
    for name, toolset, schema, handler in definitions:
        registry.register(
            name=name,
            toolset=toolset,
            schema=schema,
            handler=handler,
            description=str(schema.get("description") or ""),
        )

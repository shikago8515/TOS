"""Host-neutral source investigation rendezvous.

The package deliberately has no dependency on TOS or on a local filesystem.
Only logical repository aliases cross the network boundary.
"""

from .api import build_source_investigation_router
from .broker import SourceInvestigationBroker, SourceInvestigationError
from .projector import AnalysisInvestigationProjector
from .repository import (
    MemorySourceInvestigationRepository,
    MySqlSourceInvestigationRepository,
    SourceInvestigationRepository,
)

__all__ = [
    "AnalysisInvestigationProjector",
    "MemorySourceInvestigationRepository",
    "MySqlSourceInvestigationRepository",
    "SourceInvestigationBroker",
    "SourceInvestigationError",
    "SourceInvestigationRepository",
    "build_source_investigation_router",
]

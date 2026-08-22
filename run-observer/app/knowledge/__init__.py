"""Controlled, scope-isolated incident knowledge.

This package intentionally stores reviewed failure knowledge only.  It is not a
chat-memory or user-preference subsystem.
"""

from .api import build_knowledge_router
from .repository import (
    KnowledgeRepository,
    MemoryKnowledgeRepository,
    MySqlKnowledgeRepository,
)
from .service import KnowledgeService

__all__ = [
    "KnowledgeRepository",
    "KnowledgeService",
    "MemoryKnowledgeRepository",
    "MySqlKnowledgeRepository",
    "build_knowledge_router",
]

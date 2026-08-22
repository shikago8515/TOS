class KnowledgeError(ValueError):
    """Base error for a controlled knowledge operation."""


class KnowledgeNotFound(KnowledgeError):
    pass


class KnowledgeConflict(KnowledgeError):
    pass


class RevisionConflict(KnowledgeConflict):
    pass


class InvalidKnowledgeTransition(KnowledgeConflict):
    pass

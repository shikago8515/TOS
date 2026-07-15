class DetectionNotFoundError(LookupError):
    """识别会话不存在。"""


class DetectionExpiredError(LookupError):
    """识别会话已过期。"""


class DetectionBusyError(RuntimeError):
    """识别会话正在执行。"""


class BusinessProcessingError(RuntimeError):
    """业务模块执行失败，调用方不得直接暴露原始异常。"""

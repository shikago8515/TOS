class DetectionNotFoundError(LookupError):
    """识别会话不存在。"""


class DetectionExpiredError(LookupError):
    """识别会话已过期。"""


class DetectionBusyError(RuntimeError):
    """识别会话正在执行。"""


class BusinessProcessingError(RuntimeError):
    """业务模块执行失败，调用方不得直接暴露原始异常。"""


class PublicBusinessProcessingError(BusinessProcessingError):
    """业务模块已给出可向用户公开的修正提示。"""

    def __init__(self, public_message: str) -> None:
        super().__init__("Excel 业务文件校验失败")
        self.public_message = public_message

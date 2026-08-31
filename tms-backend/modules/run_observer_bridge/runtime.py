from __future__ import annotations

from .client import RunObserverBridgeClient


# TMS 内所有 Run Observer 生产者共用一个受控 HTTP client。应用关闭时由
# api.run_observer_api.close_run_observer_bridge 统一释放连接池。
bridge = RunObserverBridgeClient()

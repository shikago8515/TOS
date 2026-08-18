from __future__ import annotations

import time
from decimal import Decimal, InvalidOperation
from urllib.parse import urlsplit

import httpx

from ..model_http import get_model_json, post_model_json
from ..model_protocol import build_connection_request, validate_chat_completion_envelope

from .contracts import ModelConfigPatch, ModelConfigPublic, ModelConfigSnapshot, ModelConfigTestRequest
from .crypto import ApiKeyCipher
from .dynamic import AnalyzerManager
from .repository import ModelConfigRepository
from .validation import AddressResolver, system_resolver, validate_snapshot


class ModelConnectionTestError(RuntimeError):
    pass


class ModelConfigService:
    def __init__(
        self,
        repository: ModelConfigRepository,
        manager: AnalyzerManager,
        *,
        encryption_key: str,
        environment: str,
        resolver: AddressResolver = system_resolver,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._repository = repository
        self._manager = manager
        self._environment = environment
        self._resolver = resolver
        self._transport = transport
        self._cipher = ApiKeyCipher(encryption_key) if encryption_key else None

    def start(self) -> None:
        stored = self._repository.load(self._cipher)
        candidate = stored or self._manager.current()[0]
        self._manager.apply(
            validate_snapshot(candidate, environment=self._environment, resolver=self._resolver)
        )

    def close(self) -> None:
        self._repository.close()

    def get(self) -> ModelConfigPublic:
        return self._manager.current()[0].public()

    def update(self, patch: ModelConfigPatch) -> ModelConfigPublic:
        snapshot = self._merge(patch)
        snapshot = validate_snapshot(
            snapshot, environment=self._environment, resolver=self._resolver
        )
        self._repository.save(snapshot, self._cipher)
        self._manager.apply(snapshot)
        return snapshot.public()

    def test(self, request: ModelConfigTestRequest) -> dict[str, object]:
        snapshot = validate_snapshot(
            self._merge(request), environment=self._environment, resolver=self._resolver
        )
        if snapshot.provider == "rules":
            return {"ok": True, "provider": "rules", "model": "", "message": "Rules analyzer is ready"}
        headers = {"Authorization": f"Bearer {snapshot.apiKey}", "Content-Type": "application/json"}
        body = build_connection_request(snapshot.model)
        started = time.perf_counter()
        try:
            response = post_model_json(
                snapshot.endpoint,
                headers=headers,
                payload=body,
                timeout_seconds=snapshot.timeoutSeconds,
                transport=self._transport,
            )
            response.raise_for_status()
            payload = response.json()
            validate_chat_completion_envelope(payload)
        except httpx.TimeoutException as exc:
            raise ModelConnectionTestError("Model endpoint timed out") from exc
        except httpx.HTTPStatusError as exc:
            raise ModelConnectionTestError(_model_http_error(exc.response.status_code)) from exc
        except (httpx.HTTPError, OSError) as exc:
            raise ModelConnectionTestError("Model endpoint is unreachable") from exc
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise ModelConnectionTestError("Model endpoint returned an incompatible response") from exc
        return {
            "ok": True,
            "provider": snapshot.provider,
            "model": snapshot.model,
            "message": "Model endpoint connection succeeded",
            "latencyMs": round((time.perf_counter() - started) * 1000, 3),
        }

    def deepseek_balance(self, request: ModelConfigTestRequest) -> dict[str, object]:
        """Return the official DeepSeek account balance without persisting credentials."""

        snapshot = validate_snapshot(
            self._merge(request), environment=self._environment, resolver=self._resolver
        )
        host = (urlsplit(snapshot.endpoint).hostname or "").rstrip(".").lower()
        if snapshot.provider != "openai-compatible" or host != "api.deepseek.com":
            raise ModelConnectionTestError(
                "DeepSeek balance is only available for the official DeepSeek endpoint"
            )

        headers = {"Authorization": f"Bearer {snapshot.apiKey}", "Accept": "application/json"}
        try:
            response = get_model_json(
                "https://api.deepseek.com/user/balance",
                headers=headers,
                timeout_seconds=snapshot.timeoutSeconds,
                transport=self._transport,
            )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or not isinstance(payload.get("is_available"), bool):
                raise ValueError("invalid balance response")
            raw_infos = payload.get("balance_infos")
            if not isinstance(raw_infos, list):
                raise ValueError("invalid balance response")
            balance_infos = [_normalize_balance_info(item) for item in raw_infos]
        except httpx.TimeoutException as exc:
            raise ModelConnectionTestError("Model endpoint timed out") from exc
        except httpx.HTTPStatusError as exc:
            raise ModelConnectionTestError(_model_http_error(exc.response.status_code)) from exc
        except (httpx.HTTPError, OSError) as exc:
            raise ModelConnectionTestError("Model endpoint is unreachable") from exc
        except (InvalidOperation, TypeError, ValueError) as exc:
            raise ModelConnectionTestError("DeepSeek returned an incompatible balance response") from exc

        return {
            "ok": True,
            "isAvailable": payload["is_available"],
            "balanceInfos": balance_infos,
            "keyHint": f"****{snapshot.apiKey[-4:]}",
        }

    def _merge(self, patch: ModelConfigPatch) -> ModelConfigSnapshot:
        current = self._manager.current()[0]
        supplied_key = (patch.apiKey or "").strip()
        api_key = "" if patch.clearApiKey else supplied_key or current.apiKey
        return ModelConfigSnapshot(
            provider=patch.provider,
            endpoint=patch.endpoint,
            model=patch.model,
            timeoutSeconds=patch.timeoutSeconds,
            apiKey=api_key,
        )


def _model_http_error(status_code: int) -> str:
    messages = {
        400: "Model endpoint rejected the request parameters or model ID",
        401: "Model API key was rejected",
        402: "Model account has insufficient balance",
        403: "Model account is not allowed to use this model",
        404: "Model endpoint or model ID was not found",
        429: "Model endpoint rate limit was reached",
    }
    return messages.get(status_code, f"Model endpoint returned HTTP {status_code}")


def _normalize_balance_info(value: object) -> dict[str, str]:
    if not isinstance(value, dict):
        raise ValueError("invalid balance item")
    currency = value.get("currency")
    if not isinstance(currency, str) or not currency.strip() or len(currency.strip()) > 12:
        raise ValueError("invalid balance currency")
    return {
        "currency": currency.strip().upper(),
        "totalBalance": _normalize_balance_amount(value.get("total_balance")),
        "grantedBalance": _normalize_balance_amount(value.get("granted_balance")),
        "toppedUpBalance": _normalize_balance_amount(value.get("topped_up_balance")),
    }


def _normalize_balance_amount(value: object) -> str:
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        raise ValueError("invalid balance amount")
    text = str(value).strip()
    amount = Decimal(text)
    if not amount.is_finite() or amount < 0:
        raise ValueError("invalid balance amount")
    return text

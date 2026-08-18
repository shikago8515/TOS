from __future__ import annotations

import threading
from typing import Any, Protocol

from ..config import Settings
from ..store import MySqlConnectionPool
from .contracts import ModelConfigSnapshot
from .crypto import ApiKeyCipher, ConfigEncryptionError


class ModelConfigRepository(Protocol):
    def load(self, cipher: ApiKeyCipher | None) -> ModelConfigSnapshot | None: ...
    def save(self, snapshot: ModelConfigSnapshot, cipher: ApiKeyCipher | None) -> None: ...
    def close(self) -> None: ...


def _decrypt_key(row: dict[str, Any], cipher: ApiKeyCipher | None) -> str:
    nonce = row.get("api_key_nonce")
    ciphertext = row.get("api_key_ciphertext")
    if nonce is None and ciphertext is None:
        return ""
    if not nonce or not ciphertext:
        raise ConfigEncryptionError("Stored model credential is incomplete")
    if cipher is None:
        raise ConfigEncryptionError(
            "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY is required to load model credentials"
        )
    return cipher.decrypt(bytes(nonce), bytes(ciphertext))


def _encrypted_key(snapshot: ModelConfigSnapshot, cipher: ApiKeyCipher | None) -> tuple[bytes | None, bytes | None]:
    if not snapshot.apiKey:
        return None, None
    if cipher is None:
        raise ConfigEncryptionError(
            "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY is required to store model credentials"
        )
    return cipher.encrypt(snapshot.apiKey)


class MemoryModelConfigRepository:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._row: dict[str, Any] | None = None

    @property
    def encrypted_row(self) -> dict[str, Any] | None:
        with self._lock:
            return dict(self._row) if self._row else None

    def load(self, cipher: ApiKeyCipher | None) -> ModelConfigSnapshot | None:
        with self._lock:
            row = dict(self._row) if self._row else None
        if not row:
            return None
        return ModelConfigSnapshot(
            provider=row["provider"],
            endpoint=row["endpoint"],
            model=row["model_name"],
            timeoutSeconds=float(row["timeout_seconds"]),
            apiKey=_decrypt_key(row, cipher),
        )

    def save(self, snapshot: ModelConfigSnapshot, cipher: ApiKeyCipher | None) -> None:
        nonce, ciphertext = _encrypted_key(snapshot, cipher)
        row = {
            "provider": snapshot.provider,
            "endpoint": snapshot.endpoint,
            "model_name": snapshot.model,
            "timeout_seconds": snapshot.timeoutSeconds,
            "api_key_nonce": nonce,
            "api_key_ciphertext": ciphertext,
        }
        with self._lock:
            self._row = row

    def close(self) -> None:
        return None


class MySqlModelConfigRepository:
    def __init__(self, settings: Settings) -> None:
        self._pool = MySqlConnectionPool(settings, pool_size=2)

    def load(self, cipher: ApiKeyCipher | None) -> ModelConfigSnapshot | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT provider, endpoint, model_name, timeout_seconds,
                           api_key_nonce, api_key_ciphertext
                    FROM run_observer_model_config WHERE singleton_id=1
                    """
                )
                row = cursor.fetchone()
        if not row:
            return None
        return ModelConfigSnapshot(
            provider=row["provider"],
            endpoint=row.get("endpoint") or "",
            model=row.get("model_name") or "",
            timeoutSeconds=float(row["timeout_seconds"]),
            apiKey=_decrypt_key(row, cipher),
        )

    def save(self, snapshot: ModelConfigSnapshot, cipher: ApiKeyCipher | None) -> None:
        nonce, ciphertext = _encrypted_key(snapshot, cipher)
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO run_observer_model_config
                    (singleton_id, provider, endpoint, model_name, timeout_seconds,
                     api_key_nonce, api_key_ciphertext)
                    VALUES (1,%s,%s,%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE
                      provider=VALUES(provider), endpoint=VALUES(endpoint),
                      model_name=VALUES(model_name), timeout_seconds=VALUES(timeout_seconds),
                      api_key_nonce=VALUES(api_key_nonce),
                      api_key_ciphertext=VALUES(api_key_ciphertext)
                    """,
                    (
                        snapshot.provider,
                        snapshot.endpoint,
                        snapshot.model,
                        snapshot.timeoutSeconds,
                        nonce,
                        ciphertext,
                    ),
                )
            connection.commit()

    def close(self) -> None:
        self._pool.close()

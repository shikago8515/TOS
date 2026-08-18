from __future__ import annotations

import base64
import binascii
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


AAD = b"run-observer:model-config:v1"


class ConfigEncryptionError(RuntimeError):
    pass


class ApiKeyCipher:
    def __init__(self, encoded_key: str) -> None:
        self._key = self._decode_key(encoded_key)

    @staticmethod
    def _decode_key(encoded_key: str) -> bytes:
        if not encoded_key:
            raise ConfigEncryptionError(
                "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY is required to store model credentials"
            )
        try:
            key = base64.b64decode(encoded_key, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ConfigEncryptionError(
                "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY must be base64-encoded"
            ) from exc
        if len(key) != 32:
            raise ConfigEncryptionError(
                "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY must decode to exactly 32 bytes"
            )
        return key

    def encrypt(self, plaintext: str) -> tuple[bytes, bytes]:
        nonce = os.urandom(12)
        ciphertext = AESGCM(self._key).encrypt(nonce, plaintext.encode("utf-8"), AAD)
        return nonce, ciphertext

    def decrypt(self, nonce: bytes, ciphertext: bytes) -> str:
        try:
            plaintext = AESGCM(self._key).decrypt(bytes(nonce), bytes(ciphertext), AAD)
            return plaintext.decode("utf-8")
        except Exception as exc:
            raise ConfigEncryptionError("Stored model credential cannot be decrypted") from exc

"""User-bound secret storage for source-agent connection tokens."""

from __future__ import annotations

import base64
import ctypes
import os
import stat
from ctypes import wintypes
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


_PREFIX_DPAPI = "dpapi:"
_PREFIX_AES = "aesgcm:"


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


def _blob(data: bytes) -> tuple[_DataBlob, ctypes.Array]:
    buffer = ctypes.create_string_buffer(data, len(data))
    return _DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_byte))), buffer


def _dpapi_protect(data: bytes) -> bytes:
    incoming, keepalive = _blob(data)
    outgoing = _DataBlob()
    if not ctypes.windll.crypt32.CryptProtectData(
        ctypes.byref(incoming), "LuenThai source diagnostics", None, None, None, 0,
        ctypes.byref(outgoing),
    ):
        raise OSError(ctypes.get_last_error(), "CryptProtectData failed")
    try:
        return ctypes.string_at(outgoing.pbData, outgoing.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(outgoing.pbData)
        del keepalive


def _dpapi_unprotect(data: bytes) -> bytes:
    incoming, keepalive = _blob(data)
    outgoing = _DataBlob()
    if not ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(incoming), None, None, None, None, 0, ctypes.byref(outgoing)
    ):
        raise OSError(ctypes.get_last_error(), "CryptUnprotectData failed")
    try:
        return ctypes.string_at(outgoing.pbData, outgoing.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(outgoing.pbData)
        del keepalive


class SecretVault:
    """DPAPI on Windows; owner-only AES-GCM key elsewhere."""

    def __init__(self, state_dir: Path):
        self.state_dir = state_dir
        self.key_path = state_dir / "vault.key"

    def _key(self) -> bytes:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        if self.key_path.exists():
            key = self.key_path.read_bytes()
            if len(key) != 32:
                raise ValueError("source diagnostics vault key is invalid")
            return key
        key = AESGCM.generate_key(bit_length=256)
        fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, key)
            os.fsync(fd)
        finally:
            os.close(fd)
        try:
            os.chmod(self.key_path, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass
        return key

    def encrypt(self, value: str) -> str:
        raw = value.encode("utf-8")
        if os.name == "nt":
            return _PREFIX_DPAPI + base64.urlsafe_b64encode(_dpapi_protect(raw)).decode("ascii")
        nonce = os.urandom(12)
        ciphertext = AESGCM(self._key()).encrypt(nonce, raw, b"luenthai-source-diagnostics")
        return _PREFIX_AES + base64.urlsafe_b64encode(nonce + ciphertext).decode("ascii")

    def decrypt(self, value: str) -> str:
        if value.startswith(_PREFIX_DPAPI):
            raw = base64.urlsafe_b64decode(value[len(_PREFIX_DPAPI):].encode("ascii"))
            return _dpapi_unprotect(raw).decode("utf-8")
        if value.startswith(_PREFIX_AES):
            raw = base64.urlsafe_b64decode(value[len(_PREFIX_AES):].encode("ascii"))
            plaintext = AESGCM(self._key()).decrypt(raw[:12], raw[12:], b"luenthai-source-diagnostics")
            return plaintext.decode("utf-8")
        raise ValueError("source diagnostics token is not encrypted")

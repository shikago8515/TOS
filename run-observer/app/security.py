from __future__ import annotations

import hmac

from fastapi import Header, HTTPException, status


def bearer_token(authorization: str | None) -> str:
    raw = str(authorization or "").strip()
    if not raw.lower().startswith("bearer "):
        return ""
    return raw[7:].strip()


def require_token(expected: str, authorization: str | None) -> None:
    supplied = bearer_token(authorization)
    if not expected or not supplied or not hmac.compare_digest(expected.encode(), supplied.encode()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid Run Observer token")


def authorization_header(authorization: str | None = Header(default=None)) -> str | None:
    return authorization

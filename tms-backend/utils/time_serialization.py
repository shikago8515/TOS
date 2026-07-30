from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any


BEIJING_TZ = timezone(timedelta(hours=8))


def format_utc_datetime(value: Any) -> str:
    """Serialize a datetime whose naive form represents UTC."""

    if not isinstance(value, datetime):
        return str(value or "")
    source = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return source.isoformat().replace("+00:00", "Z")


def format_beijing_datetime(value: Any) -> str:
    """Format a datetime whose naive form represents UTC as Beijing wall time."""

    if not isinstance(value, datetime):
        return str(value or "")
    source = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S")


def format_database_timestamp(
    epoch_value: Any,
    fallback_value: Any = None,
) -> tuple[str, str]:
    """Serialize a MySQL TIMESTAMP/CURRENT_TIMESTAMP value without applying UTC twice.

    MySQL returns TIMESTAMP values in the session timezone as naive datetimes. The
    UNIX_TIMESTAMP alias supplied by repository queries is the absolute instant and
    therefore remains correct on servers whose session timezone is Asia/Shanghai.
    """

    try:
        source = datetime.fromtimestamp(float(epoch_value), timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return format_utc_datetime(fallback_value), format_beijing_datetime(fallback_value)
    return (
        source.isoformat().replace("+00:00", "Z"),
        source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S"),
    )

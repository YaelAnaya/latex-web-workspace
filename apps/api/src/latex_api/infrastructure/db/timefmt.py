"""UTC RFC 3339 timestamps with fixed width, so TEXT comparison in SQL is chronological."""

from __future__ import annotations

from datetime import UTC, datetime


def to_db(value: datetime) -> str:
    if value.tzinfo is None:
        raise ValueError("naive datetime")
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def from_db(value: str) -> datetime:
    return datetime.fromisoformat(value).astimezone(UTC)


def opt_from_db(value: str | None) -> datetime | None:
    return None if value is None else from_db(value)

"""UTC deadline helpers for G32 Disco still runtime."""
from __future__ import annotations

from datetime import datetime, timezone


class DeadlineExceeded(RuntimeError):
    """Raised when wall-clock deadline is reached; must not look like success."""


def parse_deadline(deadline_at: str) -> datetime:
    if not isinstance(deadline_at, str) or not deadline_at.strip():
        raise ValueError("deadline_at must be a non-empty UTC ISO string")
    s = deadline_at.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def check_deadline(deadline: datetime, where: str) -> None:
    now = datetime.now(timezone.utc)
    if now >= deadline:
        raise DeadlineExceeded(f"deadline exceeded at {where}: now={now.isoformat()} deadline={deadline.isoformat()}")

"""Passwords, sessions, API keys and rate limits."""

from __future__ import annotations

import hashlib
import secrets
import time
from uuid import UUID

from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error, InvalidHashError
from redis.asyncio import Redis

SESSION_COOKIE = "veridair_session"
API_KEY_PREFIX = "vd_"

_hasher = PasswordHasher()
# Checked when the email is unknown, so both failures take the same time.
_DUMMY_HASH = _hasher.hash(secrets.token_hex(16))


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, stored: str | None) -> bool:
    try:
        return _hasher.verify(stored or _DUMMY_HASH, password) and stored is not None
    except (Argon2Error, InvalidHashError):
        return False


def digest(token: str) -> str:
    """Tokens are random and long, so a plain SHA-256 is enough to store them safely."""
    return hashlib.sha256(token.encode()).hexdigest()


def new_api_key() -> tuple[str, str]:
    key = API_KEY_PREFIX + secrets.token_urlsafe(32)
    return key, digest(key)


async def create_session(redis: Redis, user_id: UUID, days: int) -> str:
    token = secrets.token_urlsafe(32)
    await redis.set(f"session:{digest(token)}", str(user_id), ex=days * 86_400)
    return token


async def session_user(redis: Redis, token: str) -> UUID | None:
    stored = await redis.get(f"session:{digest(token)}")
    return UUID(stored) if stored else None


async def end_session(redis: Redis, token: str) -> None:
    await redis.delete(f"session:{digest(token)}")


async def within_limit(redis: Redis, key: str, per_minute: int) -> bool:
    """Fixed one-minute window."""
    bucket = f"rate:{key}:{int(time.time() // 60)}"
    async with redis.pipeline(transaction=True) as pipe:
        pipe.incr(bucket)
        pipe.expire(bucket, 120)
        count, _ = await pipe.execute()
    return int(count) <= per_minute

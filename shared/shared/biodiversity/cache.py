"""A day's memory of what GBIF answered (phase 55, decision D491): a tile, a count, a name.
GBIF's data moves by the day, a map is panned by the second, and a public API is no place for
the same question a hundred times. Kept in Redis under a hash of the question; a Redis that does
not answer costs the cache, never the answer."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import Any

import redis.asyncio as redis_async
from redis.exceptions import RedisError

from shared.config import get_settings
from shared.logger import get_logger

log = get_logger(__name__)

PREFIX = "protect:gbif"
#: How long an answer is kept: GBIF's datasets are republished by the day or the week.
TTL_SECONDS = 24 * 3600

_client: redis_async.Redis | None = None


def _redis() -> redis_async.Redis:
    global _client
    if _client is None:
        # bytes in and out: a tile is not text
        _client = redis_async.from_url(get_settings().redis_url)
    return _client


def cache_key(kind: str, *parts: Any) -> str:
    """The key of one question: its kind and a hash of everything that makes it that question."""
    digest = hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()
    return f"{PREFIX}:{kind}:{digest[:32]}"


async def cached_bytes(
    key: str, fetch: Callable[[], Awaitable[bytes]], ttl: int = TTL_SECONDS
) -> bytes:
    """What the cache holds under the key, else what `fetch` answers, kept for a day or for
    `ttl` seconds (the fires of the hour age faster than a species' name)."""
    try:
        held = await _redis().get(key)
    except RedisError:
        log.warning("gbif cache unreadable", key=key)
        return await fetch()
    if held is not None:
        return held if isinstance(held, bytes) else str(held).encode()
    fresh = await fetch()
    try:
        await _redis().set(key, fresh, ex=ttl)
    except RedisError:
        log.warning("gbif cache unwritable", key=key)
    return fresh


async def cached_json(key: str, fetch: Callable[[], Awaitable[Any]], ttl: int = TTL_SECONDS) -> Any:
    """The same for a JSON answer."""

    async def as_bytes() -> bytes:
        return json.dumps(await fetch()).encode()

    return json.loads(await cached_bytes(key, as_bytes, ttl))

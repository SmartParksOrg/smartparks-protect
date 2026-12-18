"""One way out to a public source: a GET made again on a busy answer, and an `ApplicationError`
that says in words why there is no answer. `transport` is the seam the tests answer through."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence

import httpx

from shared.enums import ErrorCode
from shared.trace import ApplicationError
from shared.version import __version__

TIMEOUT_S = 30
USER_AGENT = f"SmartParksProtect/{__version__} (public data)"
ATTEMPTS = 3
RETRY_PAUSE_S = 1.5
RETRYABLE_STATUS = (429, 500, 502, 503, 504)

transport: httpx.AsyncBaseTransport | None = None


def unavailable(source: str, component: str, why: str, retryable: bool = False) -> ApplicationError:
    return ApplicationError(
        code=ErrorCode.CONNECTIVITY_UNAVAILABLE,
        message=f"{source} {why}",
        component=component,
        retryable=retryable,
    )


async def get(
    url: str,
    params: Sequence[tuple[str, str]] = (),
    *,
    source: str,
    component: str,
    accept: tuple[int, ...] = (200,),
    follow_redirects: bool = False,
) -> httpx.Response:
    """The source's answer with a status of `accept`. The address is never put in an error: a
    source may carry its key in the path."""
    async with httpx.AsyncClient(
        timeout=TIMEOUT_S, transport=transport, follow_redirects=follow_redirects
    ) as client:
        for attempt in range(ATTEMPTS):
            last = attempt == ATTEMPTS - 1
            try:
                response = await client.get(
                    url, params=list(params), headers={"User-Agent": USER_AGENT}
                )
            except httpx.HTTPError as error:
                if last:
                    raise unavailable(
                        source, component, f"did not answer: {error.__class__.__name__}", True
                    ) from None
            else:
                if response.status_code in accept:
                    return response
                busy = response.status_code in RETRYABLE_STATUS
                if not busy or last:
                    raise unavailable(source, component, f"answered {response.status_code}", busy)
            await asyncio.sleep(RETRY_PAUSE_S * (attempt + 1))
    raise AssertionError("unreachable")

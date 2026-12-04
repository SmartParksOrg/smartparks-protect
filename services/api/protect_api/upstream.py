"""The status of an answer that failed because an outside platform failed.

Never 502, 503 or 504: nginx replaces those with its "Protect is unavailable" answer
(decision D329) and the app then shows the whole server as down, while it was a network
server or a map service that refused (Tim, 2026-12-04: a ChirpStack that refused its token
made a device page flicker between the page and the unavailable bar).
"""

from fastapi import status

UPSTREAM_FAILED = status.HTTP_424_FAILED_DEPENDENCY

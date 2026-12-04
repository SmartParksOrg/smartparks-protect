"""An outside platform's failure is never answered as a gateway error (Tim, 2026-12-04).

nginx replaces a 502, 503 or 504 from the API with its "Protect is unavailable" answer and
the app then shows the whole server as down; `protect_api.upstream.UPSTREAM_FAILED` is the
status for a platform that refused or did not answer.
"""

import re
from pathlib import Path

import protect_api
from protect_api.upstream import UPSTREAM_FAILED

GATEWAY = re.compile(r"HTTP_50[234]_|status_code\s*=\s*50[234]\b|HTTPException\(\s*50[234]\b")


def test_no_endpoint_answers_with_a_gateway_status():
    root = Path(protect_api.__file__).parent
    # the health endpoint says 503 when Protect's own database, Redis or MinIO is down
    found = [
        f"{path.relative_to(root)}:{number}"
        for path in root.rglob("*.py")
        if path.name != "health.py"
        for number, line in enumerate(path.read_text().splitlines(), 1)
        if GATEWAY.search(line) and not line.lstrip().startswith(("#", '"'))
    ]
    assert found == []
    assert UPSTREAM_FAILED == 424

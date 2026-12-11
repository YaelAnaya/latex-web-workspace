"""Print the OpenAPI document.

Usage: ``uv run python -m latex_api.openapi > packages/api-client/openapi.json``

Offline: builds the app without starting it (no database, no filesystem side effects).
"""

from __future__ import annotations

import json
import sys
from typing import Any

from .config import Settings
from .main import create_app


def build_schema() -> dict[str, Any]:
    app = create_app(Settings(dev_mode=False))
    return app.openapi()


def main() -> None:
    sys.stdout.write(json.dumps(build_schema(), indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()

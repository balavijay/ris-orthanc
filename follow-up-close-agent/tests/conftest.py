"""Ensure follow-up-close-agent root is on sys.path and isolate OpenAI env vars during unit tests."""

from __future__ import annotations

import sys
from pathlib import Path
import pytest

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))


@pytest.fixture(autouse=True)
def _isolate_openai_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Prevent local .env OpenAI credentials from triggering live API calls in unit tests."""
    for key in (
        "OPENAI_API_KEY",
        "OPENAI_MODEL",
        "OPENAI_BASE_URL",
        "OPENAI_REASONING_EFFORT",
        "OPENAI_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(key, raising=False)

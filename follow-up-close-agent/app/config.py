"""Configuration for the Follow-Up & Close Agent microservice (Project 6)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"

# Load follow-up-close-agent/.env first, then acquire-check-agent/.env,
# then order-access-agent/.env without overriding explicitly exported env vars.
load_dotenv(BASE_DIR / ".env", override=False)
load_dotenv(BASE_DIR.parent / "acquire-check-agent" / ".env", override=False)
load_dotenv(BASE_DIR.parent / "order-access-agent" / ".env", override=False)

SERVICE_NAME = "follow-up-close-agent"
HOST = os.getenv("FOLLOW_UP_HOST") or os.getenv("FOLLOW_UP_CLOSE_HOST") or "127.0.0.1"
PORT = int(os.getenv("FOLLOW_UP_PORT") or os.getenv("FOLLOW_UP_CLOSE_PORT") or "8092")

CHECKPOINT_DB_PATH = Path(
    os.getenv("FOLLOW_UP_CHECKPOINT_DB", str(DATA_DIR / "checkpoints.db"))
)

DEFAULT_OPENAI_MODEL = "gpt-5"
DEFAULT_OPENAI_REASONING_EFFORT = "minimal"
DEFAULT_OPENAI_TIMEOUT_SECONDS = 45.0

DEFAULT_CORS_ORIGINS = [
    "http://localhost:3006",
    "http://127.0.0.1:3006",
]


def get_rules_yaml_path() -> Path:
    """Resolve confidence rules YAML: FOLLOW_UP_RULES_YAML -> ../resources/... -> ./config/..."""
    env_override = os.getenv("FOLLOW_UP_RULES_YAML", "").strip()
    if env_override:
        candidate = Path(env_override)
        if not candidate.is_absolute():
            candidate = BASE_DIR / candidate
        if candidate.exists():
            return candidate

    shared_resources = BASE_DIR.parent / "resources" / "incidental_followup_confidence_rules.yaml"
    if shared_resources.exists():
        return shared_resources

    local_fallback = BASE_DIR / "config" / "incidental_followup_confidence_rules.yaml"
    return local_fallback


RULES_YAML_PATH = get_rules_yaml_path()


def get_openai_api_key() -> str:
    """Return configured OpenAI API key from environment (or empty string)."""
    return os.getenv("OPENAI_API_KEY", "").strip()


def get_openai_model() -> str:
    """Return configured OpenAI model name, defaulting to gpt-5."""
    return os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL).strip() or DEFAULT_OPENAI_MODEL


def get_openai_base_url() -> str | None:
    """Return optional custom OpenAI-compatible base URL."""
    val = os.getenv("OPENAI_BASE_URL", "").strip()
    return val or None


def get_openai_reasoning_effort() -> str:
    """Return reasoning effort for reasoning-capable OpenAI models (e.g. gpt-5)."""
    val = os.getenv("OPENAI_REASONING_EFFORT", DEFAULT_OPENAI_REASONING_EFFORT).strip().lower()
    return val if val in {"minimal", "low", "medium", "high"} else DEFAULT_OPENAI_REASONING_EFFORT


def get_openai_timeout() -> float:
    """Return OpenAI request timeout in seconds."""
    raw = os.getenv("OPENAI_TIMEOUT_SECONDS", str(DEFAULT_OPENAI_TIMEOUT_SECONDS)).strip()
    try:
        parsed = float(raw)
        return parsed if parsed > 0 else DEFAULT_OPENAI_TIMEOUT_SECONDS
    except ValueError:
        return DEFAULT_OPENAI_TIMEOUT_SECONDS


def is_reasoning_model(model: str) -> bool:
    """Return True for OpenAI reasoning models that omit sampling temperature."""
    m = (model or "").strip().lower()
    return m.startswith(("gpt-5", "o1", "o3", "o4"))


def detect_llm_mode() -> Literal["openai", "rules_fallback"]:
    """Determine active reasoning mode based on OPENAI_API_KEY availability."""
    return "openai" if get_openai_api_key() else "rules_fallback"


def get_cors_origins() -> list[str]:
    """Return allowed CORS origins, including any configured via CORS_ORIGINS."""
    extra = os.getenv("CORS_ORIGINS", "").strip()
    if not extra:
        return list(DEFAULT_CORS_ORIGINS)
    origins = list(DEFAULT_CORS_ORIGINS)
    for item in extra.split(","):
        cleaned = item.strip()
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    return origins

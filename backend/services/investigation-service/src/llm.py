"""
Gemini client for the investigation agent (free tier).

- Structured output: Gemini must answer with an AgentAnswer JSON object, which is validated.
- Free-tier pacing: at most one call every GEMINI_MIN_INTERVAL_S seconds and at most
  GEMINI_DAILY_LIMIT calls a day (counter resets at midnight UTC). A 429 (rate limited)
  pauses calls for a minute.
- Whenever Gemini cannot answer (no key, limit reached, error, invalid answer) it raises
  LLMUnavailable, and the agent falls back on a rule-based summary.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from typing import Literal, Protocol

import structlog
from pydantic import BaseModel, Field, ValidationError

logger = structlog.get_logger()


class AgentAnswer(BaseModel):
    """What the language model must return."""

    risk_assessment: Literal["LOW", "MEDIUM", "HIGH"]
    confidence: float = Field(ge=0, le=1, description="How sure the assessment is, 0 to 1")
    recommended_action: Literal["APPROVE", "VERIFY", "BLOCK"]
    summary: str = Field(description="Two or three plain sentences for a bank analyst, with the concrete facts")
    key_evidence: list[str] = Field(description="The 2 to 5 facts that decided it, most important first")
    cited_sources: list[str] = Field(description="Ids of the knowledge passages that were used")
    follow_up_query: str | None = Field(
        default=None,
        description="Only if a specific missing piece of knowledge would change the recommendation: a search query for it; otherwise null",
    )


class LLMUnavailable(Exception):
    pass


class LLM(Protocol):
    name: str

    def available(self) -> bool: ...

    def generate(self, system: str, prompt: str) -> AgentAnswer: ...


class GeminiClient:
    def __init__(self, api_key: str | None, model: str, min_interval_s: float, daily_limit: int, timeout_s: float):
        self.name = model
        self._api_key = (api_key or "").strip() or None
        self._min_interval = max(0.0, min_interval_s)
        self._daily_limit = max(0, daily_limit)
        self._timeout_ms = int(timeout_s * 1000)
        self._lock = threading.Lock()
        self._last_call = 0.0
        self._paused_until = 0.0
        self._day = self._today()
        self.calls_today = 0
        self.failures = 0
        self.last_error: str | None = None
        self._client = None

    @staticmethod
    def _today() -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")

    @property
    def configured(self) -> bool:
        return self._api_key is not None

    def _roll_day(self) -> None:
        today = self._today()
        if today != self._day:
            self._day, self.calls_today = today, 0

    def available(self) -> bool:
        with self._lock:
            self._roll_day()
            return self.configured and self.calls_today < self._daily_limit and time.monotonic() >= self._paused_until

    def status(self) -> dict:
        with self._lock:
            self._roll_day()
            return {
                "configured": self.configured,
                "model": self.name,
                "callsToday": self.calls_today,
                "dailyLimit": self._daily_limit,
                "minIntervalSeconds": self._min_interval,
                "pausedForSeconds": max(0, round(self._paused_until - time.monotonic())),
                "failures": self.failures,
                "lastError": self.last_error,
            }

    def _get_client(self):
        if self._client is None:
            from google import genai
            from google.genai import types

            self._client = genai.Client(api_key=self._api_key, http_options=types.HttpOptions(timeout=self._timeout_ms))
        return self._client

    def generate(self, system: str, prompt: str) -> AgentAnswer:
        if not self.configured:
            raise LLMUnavailable("no GEMINI_API_KEY configured")
        with self._lock:
            self._roll_day()
            if self.calls_today >= self._daily_limit:
                raise LLMUnavailable(f"daily limit of {self._daily_limit} Gemini calls reached")
            now = time.monotonic()
            if now < self._paused_until:
                raise LLMUnavailable("Gemini rate limit: paused")
            wait = self._last_call + self._min_interval - now
            if wait > 0:
                time.sleep(wait)  # the agent runs one investigation at a time, so this only paces it
            self._last_call = time.monotonic()
            self.calls_today += 1

        from google.genai import errors, types

        try:
            response = self._get_client().models.generate_content(
                model=self.name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system,
                    temperature=0.2,
                    response_mime_type="application/json",
                    response_schema=AgentAnswer,
                ),
            )
        except errors.APIError as e:
            self.failures += 1
            self.last_error = f"{e.code}: {e.message}"[:300]
            if e.code == 429:
                with self._lock:
                    self._paused_until = time.monotonic() + 60
            logger.warning("gemini_error", code=e.code, error=self.last_error)
            raise LLMUnavailable(self.last_error) from e
        except Exception as e:  # network errors, timeouts
            self.failures += 1
            self.last_error = str(e)[:300]
            logger.warning("gemini_error", error=self.last_error)
            raise LLMUnavailable(self.last_error) from e

        try:
            parsed = response.parsed
            if isinstance(parsed, AgentAnswer):
                return parsed
            return AgentAnswer.model_validate(json.loads(response.text or ""))
        except (ValidationError, ValueError, TypeError) as e:
            self.failures += 1
            self.last_error = f"invalid answer: {e}"[:300]
            logger.warning("gemini_invalid_answer", error=self.last_error)
            raise LLMUnavailable(self.last_error) from e


_llm: GeminiClient | None = None


def get_llm() -> GeminiClient:
    global _llm
    if _llm is None:
        from src.config import get_settings

        s = get_settings()
        _llm = GeminiClient(s.gemini_api_key, s.gemini_model, s.gemini_min_interval_s, s.gemini_daily_limit, s.gemini_timeout_s)
    return _llm

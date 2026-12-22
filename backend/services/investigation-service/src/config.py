"""SentinelPay Investigation Service - configuration (environment variables, shared backend/.env)."""
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE_DIR = Path(__file__).resolve().parents[1]
# backend/.env (this file is backend/services/investigation-service/src/config.py)
_BACKEND_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    service_name: str = Field(default="investigation-service")
    service_port: int = Field(default=8001)

    # Postgres (read-only use: transaction, customer history, confirmed fraud cases)
    database_url: str = Field(default="postgresql://user:password@localhost:5433/sentinelpay")

    # Kafka
    kafka_bootstrap_servers: str = Field(default="localhost:9092")
    kafka_group_id: str = Field(default="investigation-service-group")
    kafka_requests_topic: str = Field(default="investigation-requests")
    kafka_investigations_topic: str = Field(default="investigations")

    # Gemini (free tier). Without a key the agent still runs and writes a rule-based summary.
    gemini_api_key: str | None = Field(default=None)
    # An alias that follows Google's newest Flash-Lite model, which has the highest free limits.
    # Pin a fixed model (for example gemini-3.5-flash-lite) for repeatable results.
    gemini_model: str = Field(default="gemini-flash-lite-latest")
    # Stay under the free tier: at most one call every N seconds, and a daily cap.
    gemini_min_interval_s: float = Field(default=6.0)
    gemini_daily_limit: int = Field(default=200)
    gemini_timeout_s: float = Field(default=45.0)

    # Agent
    agent_max_llm_calls: int = Field(default=2)  # reasoning, plus at most one follow-up search
    agent_queue_size: int = Field(default=500)

    # Knowledge base (ChromaDB, embedded, stored on disk)
    knowledge_dir: Path = Field(default=SERVICE_DIR / "knowledge")
    chroma_dir: Path = Field(default=SERVICE_DIR / "data" / "chroma")
    cases_refresh_s: int = Field(default=300)  # re-index confirmed fraud cases this often

    model_config = SettingsConfigDict(
        env_file=(str(_BACKEND_ENV_FILE), ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    @property
    def llm_configured(self) -> bool:
        return bool(self.gemini_api_key and self.gemini_api_key.strip())


@lru_cache
def get_settings() -> Settings:
    return Settings()

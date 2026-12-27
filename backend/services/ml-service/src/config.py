"""SentinelPay ML Service - configuration (environment variables, shared backend/.env)."""
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE_DIR = Path(__file__).resolve().parents[1]
# backend/.env (this file is backend/services/ml-service/src/config.py)
_BACKEND_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    service_name: str = Field(default="ml-service")
    service_port: int = Field(default=8000)

    # Kafka
    kafka_bootstrap_servers: str = Field(default="localhost:9092")
    kafka_group_id: str = Field(default="ml-service-group")
    kafka_transactions_topic: str = Field(default="transactions")
    kafka_anomalies_topic: str = Field(default="anomalies")  # Isolation Forest MEDIUM / HIGH only
    kafka_scores_topic: str = Field(default="scores")  # every transaction, both models
    kafka_security_protocol: str = Field(default="PLAINTEXT")
    kafka_sasl_mechanism: str | None = Field(default=None)
    kafka_sasl_username: str | None = Field(default=None)
    kafka_sasl_password: str | None = Field(default=None)

    # Models: <ml_models_dir>/<family>/<version>/. Empty version = the one in that family's ACTIVE.
    ml_models_dir: Path = Field(default=SERVICE_DIR / "models")
    ml_model_version: str | None = Field(default=None)  # Isolation Forest
    ml_xgboost_version: str | None = Field(default=None)
    # The training dataset (git-ignored). Needed only to retrain from the console.
    ml_dataset_path: Path = Field(default=SERVICE_DIR.parents[2] / "dataset" / "FraudX_SimS.csv")

    # Shared backend/.env first; a local ml-service/.env (optional) overrides it.
    # The shared .env holds settings for every service; the ones not defined here are ignored.
    model_config = SettingsConfigDict(
        env_file=(str(_BACKEND_ENV_FILE), ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        protected_namespaces=(),
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()

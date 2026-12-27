"""SentinelPay ML Service - Kafka event and API schemas."""
from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Severity(str, Enum):
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"
    CRITICAL = "CRITICAL"  # kept for consumers that accept it; this model never emits it


# ---------------------------------------------------------------------------
# Kafka events. Field names follow what ingestion publishes and what the
# analytics and notification services read from the `anomalies` topic.
# ---------------------------------------------------------------------------

class TransactionMeta(BaseModel):
    trace_id: str
    timestamp: datetime
    source: str = "REALTIME_API"
    user_id: str
    end_user_id: str | None = None
    batch_id: str | None = None


class TransactionData(BaseModel):
    model_config = ConfigDict(extra="ignore")

    tx_id: str
    amount: float
    currency: str = "USD"
    location: str | None = None
    merchant: str | None = None
    category: str | None = None
    # The full Transaction row from ingestion, with the Context Engine features.
    details: dict[str, Any] | None = None


class TransactionEvent(BaseModel):
    model_config = ConfigDict(extra="ignore")

    meta: TransactionMeta
    data: TransactionData


class AnalysisResult(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    rule_flags: list[str] = Field(default_factory=list)  # codes of the unusual values
    ml_score: float  # Isolation Forest anomaly score, (0, 1]
    ml_prediction: str  # "ANOMALY" when published
    model_version: str


class Verdict(BaseModel):
    final_severity: Severity
    explanation: str


class AnomalyEvent(BaseModel):
    meta: TransactionMeta
    data: TransactionData
    analysis: AnalysisResult
    verdict: Verdict


class ForestResult(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    model_version: str
    score: float
    severity: Severity
    flags: list[str] = Field(default_factory=list)
    explanation: str = ""


class ShapReason(BaseModel):
    feature: str
    shap: float  # contribution in log-odds, > 0 = towards fraud
    text: str


class XGBoostResult(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    model_version: str
    fraud_probability: float
    risk_level: Severity  # LOW / MEDIUM / HIGH
    expected_loss: float  # fraud_probability x amount
    reasons: list[ShapReason] = Field(default_factory=list)


class ScoreEvent(BaseModel):
    """Published to the `scores` topic for EVERY scored transaction."""
    meta: TransactionMeta
    tx_id: str
    isolation_forest: ForestResult
    xgboost: XGBoostResult | None = None  # None when no XGBoost model is loaded


# ---------------------------------------------------------------------------
# REST API
# ---------------------------------------------------------------------------

class HealthResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    status: str  # "healthy" when a model is loaded, otherwise "degraded"
    model_version: str | None = None  # Isolation Forest version
    xgboost_version: str | None = None
    kafka_connected: bool = False


class ScoreRequest(BaseModel):
    """Raw transaction fields, named as on the Transaction row."""
    amount: float
    amountToAvgRatio: float
    txCount1h: int
    amount24h: float
    geoDistance: float
    distanceFromLastTxn: float | None = None
    timeSinceLastTxnMin: float | None = None
    visitCount: int
    isNewDevice: bool
    hour: int = Field(ge=0, le=23)
    isNight: bool
    highRiskMcc: bool
    channel: str
    currency: str


class ScoreResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    score: float
    severity: Severity
    flagged: bool
    flags: list[str]
    reasons: list[str]
    explanation: str
    model_version: str
    xgboost: XGBoostResult | None = None

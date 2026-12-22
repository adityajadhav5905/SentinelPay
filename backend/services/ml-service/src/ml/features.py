"""
Model features, shared by offline training and live scoring.

Ingestion (Context Engine) computes the raw transaction fields and stores them on
the Transaction row; the same row is sent on the `transactions` Kafka topic as
`data.details`. Offline, `src/ml/dataset.py` rebuilds exactly the same raw fields
from dataset/FraudX_SimS.csv. Both paths then go through `build_matrix()` below,
so training and live scoring can never use different feature definitions.

Raw fields (camelCase, as on the Transaction row):
    amount, amountToAvgRatio, txCount1h, amount24h, geoDistance,
    distanceFromLastTxn, timeSinceLastTxnMin, visitCount, isNewDevice,
    hour, isNight, highRiskMcc, channel, currency

The simulator's ground-truth fields (simScenario, simIsFraud) are never read here.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

# Currency the dataset amounts are in. A payment in any other currency is "foreign".
BASE_CURRENCY = "USD"

# Ingestion keeps 25 h of history per customer, so a gap longer than this shows up
# as "no previous payment" (null). Nulls are filled with this cap.
MAX_GAP_MIN = 25 * 60

RAW_FIELDS = [
    "amount",
    "amountToAvgRatio",
    "txCount1h",
    "amount24h",
    "geoDistance",
    "distanceFromLastTxn",
    "timeSinceLastTxnMin",
    "visitCount",
    "isNewDevice",
    "hour",
    "isNight",
    "highRiskMcc",
    "channel",
    "currency",
]


@dataclass(frozen=True)
class Feature:
    name: str
    # Which side of the genuine distribution is risky:
    # "high" = large values, "low" = small values, "both" = either side
    # (e.g. tiny card-testing amounts as well as large ones).
    unusual: str


FEATURES: list[Feature] = [
    Feature("log_amount", "both"),
    Feature("log_amount_to_avg", "both"),
    Feature("tx_count_1h", "high"),
    Feature("log_amount_24h", "high"),
    Feature("geo_distance", "high"),
    Feature("distance_from_last", "high"),
    Feature("log_minutes_since_last", "low"),
    Feature("travel_speed", "high"),
    Feature("visit_count_24h", "high"),
    Feature("is_new_device", "high"),
    Feature("is_night", "high"),
    Feature("high_risk_mcc", "high"),
    Feature("is_online", "high"),
    Feature("is_foreign_currency", "high"),
]
FEATURE_NAMES = [f.name for f in FEATURES]


def build_matrix(raw: pd.DataFrame, feature_names: list[str] | None = None) -> pd.DataFrame:
    """Turns raw transaction fields into the model's feature matrix (one row per transaction)."""
    gap = pd.to_numeric(raw["timeSinceLastTxnMin"], errors="coerce")
    has_last = gap.notna()
    gap = gap.fillna(MAX_GAP_MIN).clip(0, MAX_GAP_MIN)
    dist_last = pd.to_numeric(raw["distanceFromLastTxn"], errors="coerce").fillna(0.0).clip(lower=0)

    out = pd.DataFrame(index=raw.index)
    out["log_amount"] = np.log1p(raw["amount"].astype(float).clip(lower=0))
    out["log_amount_to_avg"] = np.log1p(raw["amountToAvgRatio"].astype(float).clip(lower=0))
    out["tx_count_1h"] = raw["txCount1h"].astype(float)
    out["log_amount_24h"] = np.log1p(raw["amount24h"].astype(float).clip(lower=0))
    out["geo_distance"] = raw["geoDistance"].astype(float)
    out["distance_from_last"] = dist_last
    out["log_minutes_since_last"] = np.log1p(gap)
    # Map units per minute since the previous payment; 0 when there is no previous one.
    out["travel_speed"] = np.where(has_last, dist_last / np.maximum(gap, 0.5), 0.0)
    out["visit_count_24h"] = raw["visitCount"].astype(float)
    out["is_new_device"] = raw["isNewDevice"].astype(bool).astype(float)
    out["is_night"] = raw["isNight"].astype(bool).astype(float)
    out["high_risk_mcc"] = raw["highRiskMcc"].astype(bool).astype(float)
    out["is_online"] = (raw["channel"].astype(str) != "POS").astype(float)
    out["is_foreign_currency"] = (raw["currency"].astype(str) != BASE_CURRENCY).astype(float)

    names = feature_names or FEATURE_NAMES
    return out[names]


def fit_one_sided(genuine: pd.DataFrame) -> dict:
    """
    For each one-directional, non-binary feature, the genuine median (fitted on training rows).

    Isolation Forest isolates extremes on BOTH sides of every feature. For velocity and
    distance features only one side is risky: a customer with no payments in the last
    25 hours (txCount1h 0, amount24h 0, no previous payment) is not suspicious, but the
    dataset's customers pay about 24 times a day, so such quiet rows never occur in
    training and would look extreme. Pinning the safe side to the genuine median keeps
    the forest isolating only the risky side.
    """
    bounds = {}
    for f in FEATURES:
        if f.unusual == "both" or f.name not in genuine.columns:
            continue
        col = genuine[f.name]
        if set(col.unique()) <= {0.0, 1.0}:
            continue  # binary: nothing to pin
        bounds[f.name] = {
            "pin": "below" if f.unusual == "high" else "above",
            "value": round(float(col.median()), 6),
        }
    return bounds


def apply_one_sided(X: pd.DataFrame, bounds: dict) -> pd.DataFrame:
    """Applies fit_one_sided() bounds: values on the safe side become the median."""
    X = X.copy()
    for name, b in bounds.items():
        if name in X.columns:
            X[name] = X[name].clip(lower=b["value"]) if b["pin"] == "below" else X[name].clip(upper=b["value"])
    return X


def raw_from_transaction(details: dict) -> dict:
    """Picks the raw fields from a Transaction row (the Kafka event's data.details)."""
    missing = [f for f in RAW_FIELDS if f not in details]
    if missing:
        raise ValueError(f"transaction is missing fields: {', '.join(missing)}")
    return {f: details[f] for f in RAW_FIELDS}

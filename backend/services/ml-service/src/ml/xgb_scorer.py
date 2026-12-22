"""
XGBoost scorer: loads a versioned model and scores one transaction.

    models/xgboost/ACTIVE                 text file with the active version
    models/xgboost/<version>/model.json   XGBoost booster
    models/xgboost/<version>/metadata.json

Input = the Isolation Forest features + the forest's anomaly score. The model is
only loaded when it was trained on the SAME forest version that is loaded, since
its anomaly_score input must mean the same thing.

Output: P(fraud) (corrected for scale_pos_weight), LOW / MEDIUM / HIGH from the
cut-offs tuned on validation, expected loss = P(fraud) x amount, and the top
TreeSHAP reasons (features that pushed the probability up), in plain language.
"""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd
import xgboost as xgb

from src.ml.supervised import ANOMALY_FEATURE, correct_for_weighting, top_reasons

MODEL_FAMILY = "xgboost"
MAX_REASONS = 5


def _money(x: float) -> str:
    return f"₹{x:,.2f}"


def reason_text(name: str, raw: dict, anomaly_score: float) -> str:
    """States the transaction's own value for a feature (the SHAP value gives the direction)."""
    gap = raw.get("timeSinceLastTxnMin")
    if name == ANOMALY_FEATURE:
        return f"Anomaly score {anomaly_score:.2f} (Isolation Forest)"
    if name == "log_amount":
        return f"Amount {_money(float(raw['amount']))}"
    if name == "log_amount_to_avg":
        return f"Amount is {float(raw['amountToAvgRatio']):.2f}x the customer's average"
    if name == "tx_count_1h":
        return f"{int(raw['txCount1h'])} earlier payments in the last hour"
    if name == "log_amount_24h":
        return f"{_money(float(raw['amount24h']))} spent in the previous 24 hours"
    if name == "geo_distance":
        return f"Merchant is {float(raw['geoDistance']):.0f} map units from home"
    if name == "distance_from_last":
        if raw.get("distanceFromLastTxn") is None:
            return "No earlier payment in the last 25 hours"
        return f"{float(raw['distanceFromLastTxn']):.0f} map units from the previous payment"
    if name == "log_minutes_since_last":
        return "No earlier payment in the last 25 hours" if gap is None else f"{float(gap):.1f} min since the previous payment"
    if name == "travel_speed":
        if gap is None or raw.get("distanceFromLastTxn") is None:
            return "No earlier payment in the last 25 hours"
        return f"Moved {float(raw['distanceFromLastTxn']):.0f} map units in {float(gap):.1f} min"
    if name == "visit_count_24h":
        return f"{int(raw['visitCount'])} earlier payments at this merchant in 24 hours"
    if name == "is_new_device":
        return "New device for this customer" if raw["isNewDevice"] else "Known device"
    if name == "is_night":
        return f"{'Night-time' if raw['isNight'] else 'Daytime'} payment ({int(raw['hour']):02d}:00)"
    if name == "high_risk_mcc":
        return "High-risk merchant category" if raw["highRiskMcc"] else "Ordinary merchant category"
    if name == "is_online":
        return f"{raw['channel']} payment"
    if name == "is_foreign_currency":
        return f"Paid in {raw['currency']}"
    return name


@dataclass
class RiskResult:
    probability: float
    risk_level: str  # LOW / MEDIUM / HIGH
    expected_loss: float
    reasons: list[dict] = field(default_factory=list)  # {feature, shap, text}


class XGBoostScorer:
    def __init__(self) -> None:
        self._booster: xgb.Booster | None = None
        self.metadata: dict | None = None
        self.version: str | None = None
        # A retrained version can be loaded while payments are being scored (RetrainJob)
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._booster is not None

    def load(self, models_dir: Path, forest_version: str | None, version: str | None = None) -> None:
        family_dir = Path(models_dir) / MODEL_FAMILY
        if version is None:
            active = family_dir / "ACTIVE"
            if not active.exists():
                raise FileNotFoundError(f"No active model in {family_dir}. Run scripts/train_xgboost.py")
            version = active.read_text(encoding="utf-8").strip()
        version_dir = family_dir / version
        metadata = json.loads((version_dir / "metadata.json").read_text(encoding="utf-8"))
        needed = metadata["depends_on"]["isolation_forest"]
        if needed != forest_version:
            raise RuntimeError(
                f"XGBoost {version} was trained on Isolation Forest {needed}, but {forest_version} is loaded"
            )
        booster = xgb.Booster()
        booster.load_model(version_dir / "model.json")
        with self._lock:
            self._booster, self.metadata, self.version = booster, metadata, version

    def score(self, forest_features: pd.DataFrame, anomaly_score: float, raw: dict) -> RiskResult:
        """forest_features: one row from features.build_matrix (before one-sided pinning)."""
        with self._lock:
            booster, metadata = self._booster, self.metadata
        if booster is None or metadata is None:
            raise RuntimeError("XGBoost model not loaded")
        names = metadata["features"]
        x = forest_features.copy()
        x[ANOMALY_FEATURE] = anomaly_score
        dm = xgb.DMatrix(x[names], feature_names=names)
        best = metadata["params"]["n_trees"]
        raw_p = float(booster.predict(dm, iteration_range=(0, best))[0])
        probability = float(correct_for_weighting(np.array([raw_p]), metadata["params"]["scale_pos_weight"])[0])

        t = metadata["thresholds"]
        level = "HIGH" if probability >= t["high"] else "MEDIUM" if probability >= t["medium"] else "LOW"

        contribs = booster.predict(dm, pred_contribs=True, iteration_range=(0, best))
        reasons = [
            {**r, "text": reason_text(r["feature"], raw, anomaly_score)}
            for r in top_reasons(contribs, names, k=MAX_REASONS)[0]
        ]
        return RiskResult(
            probability=round(probability, 6),
            risk_level=level,
            expected_loss=round(probability * float(raw["amount"]), 2),
            reasons=reasons,
        )


_scorer: XGBoostScorer | None = None


def get_xgb_scorer() -> XGBoostScorer:
    global _scorer
    if _scorer is None:
        _scorer = XGBoostScorer()
    return _scorer

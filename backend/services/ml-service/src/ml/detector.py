"""
Isolation Forest detector: loads a versioned model and scores one transaction.

Model store layout (written by scripts/train_isolation_forest.py):

    models/isolation_forest/ACTIVE              text file with the active version
    models/isolation_forest/<version>/model.joblib
    models/isolation_forest/<version>/metadata.json

Score: the Isolation Forest anomaly score s(x) from Liu et al. (2008), i.e.
sklearn's -score_samples(x). It lies in (0, 1]; higher means easier to isolate,
so more unusual compared with the genuine payments the model was trained on.

Severity: MEDIUM / HIGH cut-offs are chosen on the validation days so that a set
share of genuine payments is flagged (stored in metadata.json). Below MEDIUM the
transaction is LOW and nothing is published.

Velocity and distance features are one-sided (see features.fit_one_sided): their
safe side is pinned to the genuine median before scoring.

Explanation: Isolation Forest has no labels, so it cannot say "this is fraud
because". What it can say is which of the transaction's values are rare among
genuine payments, on the risky side; those are listed, rarest first.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

from src.ml.features import FEATURES, apply_one_sided, build_matrix, raw_from_transaction

MODEL_FAMILY = "isolation_forest"
# A value counts as unusual when at most this share of genuine payments is as extreme.
RARE_SHARE = 0.05
MAX_REASONS = 4

# Codes for a value that is unusually LOW where both sides are risky.
LOW_FLAG_CODES = {
    "log_amount": "SMALL_AMOUNT",
    "log_amount_to_avg": "BELOW_USUAL_AMOUNT",
}

FLAG_CODES = {
    "log_amount": "HIGH_AMOUNT",
    "log_amount_to_avg": "AMOUNT_SPIKE",
    "tx_count_1h": "BURST",
    "log_amount_24h": "HIGH_24H_SPEND",
    "geo_distance": "FAR_FROM_HOME",
    "distance_from_last": "FAR_FROM_LAST",
    "log_minutes_since_last": "QUICK_SUCCESSION",
    "travel_speed": "IMPOSSIBLE_TRAVEL",
    "visit_count_24h": "REPEAT_HITS",
    "is_new_device": "NEW_DEVICE",
    "is_night": "NIGHT",
    "high_risk_mcc": "HIGH_RISK_MCC",
    "is_online": "ONLINE",
    "is_foreign_currency": "FOREIGN_CURRENCY",
}


def _money(x: float) -> str:
    return f"₹{x:,.2f}"


def _describe(name: str, raw: dict, low: bool = False) -> str:
    """Plain-language description of one unusual value, using the raw transaction fields."""
    if low and name == "log_amount":
        return f"Very small amount ({_money(float(raw['amount']))})"
    if low and name == "log_amount_to_avg":
        return f"Amount is only {float(raw['amountToAvgRatio']):.2f}x the customer's average"
    if name == "log_amount":
        return f"Large amount ({_money(float(raw['amount']))})"
    if name == "log_amount_to_avg":
        return f"Amount is {float(raw['amountToAvgRatio']):.1f}x the customer's average"
    if name == "tx_count_1h":
        return f"{int(raw['txCount1h'])} earlier payments in the last hour"
    if name == "log_amount_24h":
        return f"{_money(float(raw['amount24h']))} already spent in the last 24 hours"
    if name == "geo_distance":
        return f"Merchant is {float(raw['geoDistance']):.0f} map units from home"
    if name == "distance_from_last":
        return f"{float(raw['distanceFromLastTxn']):.0f} map units from the previous payment"
    if name == "log_minutes_since_last":
        return f"Only {float(raw['timeSinceLastTxnMin']):.1f} min after the previous payment"
    if name == "travel_speed":
        return (
            f"Moved {float(raw['distanceFromLastTxn']):.0f} map units in "
            f"{float(raw['timeSinceLastTxnMin']):.1f} min"
        )
    if name == "visit_count_24h":
        return f"{int(raw['visitCount'])} earlier payments at this merchant in 24 hours"
    if name == "is_new_device":
        return "New device for this customer"
    if name == "is_night":
        return f"Night-time payment ({int(raw['hour']):02d}:00)"
    if name == "high_risk_mcc":
        return "High-risk merchant category"
    if name == "is_online":
        return f"{raw['channel']} payment (most genuine payments are in store)"
    if name == "is_foreign_currency":
        return f"Paid in {raw['currency']}"
    return name


# A yes/no value present in fewer than this share of genuine training payments
# counts as outside the genuine range (night-time: 0.03% of genuine payments).
RARE_BINARY_SHARE = 0.001


def outside_genuine_range(X: pd.DataFrame, metadata: dict) -> np.ndarray:
    """
    True where a payment does something genuine customers (almost) never do:
      - a continuous value ABOVE every genuine training payment, e.g. an amount over
        2.9x the customer's average (the genuine maximum) or above the largest
        genuine amount; only the high side is checked, since tiny amounts and
        same-second payments do occur among genuine payments
      - a yes/no signal found in fewer than 0.1% of genuine training payments,
        e.g. a night-time payment

    The forest handles such payments poorly: a feature that hardly varies in genuine
    data (night) is almost never split on, and one extreme value among 14 features
    only shortens the isolation path a little. They are treated as HIGH. The training
    report counts how many genuine and fraud payments this flags.
    """
    reference = metadata["genuine_reference"]
    out = np.zeros(len(X), dtype=bool)
    for name in metadata["features"]:
        ref, v = reference[name], X[name].to_numpy(dtype=float)
        if ref["kind"] == "binary":
            if ref["share_of_ones"] < RARE_BINARY_SHARE:
                out |= v >= 0.5
        elif next(f.unusual for f in FEATURES if f.name == name) in ("high", "both"):
            out |= v > ref["quantiles"][-1]
    return out


@dataclass
class ScoreResult:
    score: float
    severity: str  # LOW / MEDIUM / HIGH
    flags: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    explanation: str = ""
    # For the XGBoost step: the unrounded score, the feature row (before one-sided
    # pinning) and the raw transaction fields.
    exact_score: float = 0.0
    features: pd.DataFrame | None = field(default=None, repr=False)
    raw: dict | None = field(default=None, repr=False)


class IsolationForestDetector:
    def __init__(self) -> None:
        self._model = None
        self.metadata: dict | None = None
        self.version: str | None = None

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def load(self, models_dir: Path, version: str | None = None) -> None:
        """Loads `version`, or the version named in ACTIVE. Raises if it cannot."""
        family_dir = Path(models_dir) / MODEL_FAMILY
        if version is None:
            active = family_dir / "ACTIVE"
            if not active.exists():
                raise FileNotFoundError(
                    f"No active model in {family_dir}. Run scripts/train_isolation_forest.py"
                )
            version = active.read_text(encoding="utf-8").strip()
        version_dir = family_dir / version
        metadata = json.loads((version_dir / "metadata.json").read_text(encoding="utf-8"))
        model = joblib.load(version_dir / "model.joblib")
        self._model, self.metadata, self.version = model, metadata, version

    def score_transaction(self, details: dict) -> ScoreResult:
        """Scores one Transaction row (the Kafka event's data.details)."""
        if not self.is_loaded or self.metadata is None:
            raise RuntimeError("model not loaded")
        raw = raw_from_transaction(details)
        x = build_matrix(pd.DataFrame([raw]), self.metadata["features"])
        x_model = apply_one_sided(x, self.metadata.get("one_sided", {}))
        score = float(-self._model.score_samples(x_model)[0])

        thresholds = self.metadata["thresholds"]
        if score >= thresholds["high"] or outside_genuine_range(x, self.metadata)[0]:
            severity = "HIGH"
        elif score >= thresholds["medium"]:
            severity = "MEDIUM"
        else:
            severity = "LOW"

        flags, reasons = self._unusual_values(x.iloc[0], raw)
        explanation = (
            ". ".join(reasons)
            if reasons
            else "Unusual combination of values that are each common on their own"
        )
        return ScoreResult(round(score, 4), severity, flags, reasons, explanation, score, x, raw)

    def _unusual_values(self, row: pd.Series, raw: dict) -> tuple[list[str], list[str]]:
        reference = self.metadata["genuine_reference"]
        directions = {f.name: f.unusual for f in FEATURES}
        rare: list[tuple[float, str, bool]] = []  # (share of genuine as extreme, feature, is_low)
        for name in self.metadata["features"]:
            ref = reference[name]
            value = float(row[name])
            if ref["kind"] == "binary":
                share, low = (ref["share_of_ones"] if value >= 0.5 else 1.0), False
            else:
                grid = np.asarray(ref["quantiles"])
                steps = len(grid) - 1
                upper = 1.0 - np.searchsorted(grid, value, side="left") / steps
                lower = np.searchsorted(grid, value, side="right") / steps
                direction = directions[name]
                if direction == "high":
                    share, low = upper, False
                elif direction == "low":
                    share, low = lower, True
                else:
                    share, low = (lower, True) if lower < upper else (upper, False)
            if share <= RARE_SHARE:
                rare.append((share, name, low))
        rare.sort()
        picked = rare[:MAX_REASONS]
        flags = [
            LOW_FLAG_CODES[n] if low and directions[n] == "both" else FLAG_CODES[n]
            for _, n, low in picked
        ]
        reasons = [_describe(n, raw, low=low and directions[n] == "both") for _, n, low in picked]
        return flags, reasons


_detector: IsolationForestDetector | None = None


def get_detector() -> IsolationForestDetector:
    global _detector
    if _detector is None:
        _detector = IsolationForestDetector()
    return _detector

"""Tests for the XGBoost helpers."""
import numpy as np
import pytest

from src.ml.supervised import correct_for_weighting, mean_abs_shap, top_reasons


def test_weighting_correction_divides_the_odds() -> None:
    # model odds 1:1 with weight 9 -> true odds 1:9 -> probability 0.1
    assert correct_for_weighting(np.array([0.5]), 9.0)[0] == pytest.approx(0.1)
    assert correct_for_weighting(np.array([0.2]), 1.0)[0] == pytest.approx(0.2)


def test_top_reasons_keeps_positive_contributions_in_order() -> None:
    contribs = np.array([[0.5, -1.0, 2.0, 0.0, -3.0]])  # last column is the bias
    assert top_reasons(contribs, ["a", "b", "c", "d"], k=3)[0] == [
        {"feature": "c", "shap": 2.0}, {"feature": "a", "shap": 0.5},
    ]


def test_mean_abs_shap_ranks_features() -> None:
    contribs = np.array([[1.0, -3.0, 0.0], [1.0, 1.0, 0.0]])
    assert list(mean_abs_shap(contribs, ["a", "b"])) == ["b", "a"]


# --- tests that need both trained models ---------------------------------------
from src.config import get_settings  # noqa: E402
from src.ml.detector import IsolationForestDetector  # noqa: E402
from src.ml.xgb_scorer import XGBoostScorer, reason_text  # noqa: E402

MODELS = get_settings().ml_models_dir
needs_models = pytest.mark.skipif(
    not (MODELS / "isolation_forest" / "ACTIVE").exists() or not (MODELS / "xgboost" / "ACTIVE").exists(),
    reason="train both models first",
)
NORMAL = {
    "amount": 90.0, "amountToAvgRatio": 0.9, "txCount1h": 2, "amount24h": 1800.0,
    "geoDistance": 20.0, "distanceFromLastTxn": 15.0, "timeSinceLastTxnMin": 30.0,
    "visitCount": 0, "isNewDevice": False, "hour": 14, "isNight": False,
    "highRiskMcc": False, "channel": "POS", "currency": "USD",
}


@pytest.fixture(scope="module")
def models():
    det = IsolationForestDetector()
    det.load(MODELS)
    sc = XGBoostScorer()
    sc.load(MODELS, det.version)
    return det, sc


@needs_models
def test_xgboost_refuses_a_different_forest_version() -> None:
    with pytest.raises(RuntimeError):
        XGBoostScorer().load(MODELS, "v0.0.0")


@needs_models
def test_risk_levels_and_reasons(models) -> None:
    det, sc = models
    normal = det.score_transaction(NORMAL)
    low = sc.score(normal.features, normal.exact_score, normal.raw)
    assert low.risk_level == "LOW" and 0 <= low.probability < sc.metadata["thresholds"]["medium"]

    online_night = {**NORMAL, "channel": "Web", "currency": "GBP", "isNight": True, "hour": 3, "geoDistance": 80.0}
    r = det.score_transaction(online_night)
    risky = sc.score(r.features, r.exact_score, r.raw)
    assert risky.risk_level in ("MEDIUM", "HIGH") and risky.probability > low.probability
    assert risky.expected_loss == pytest.approx(risky.probability * online_night["amount"], abs=0.01)
    assert risky.reasons and all(x["shap"] > 0 and x["text"] for x in risky.reasons)
    assert len(risky.reasons) <= 5


def test_reason_text_handles_missing_history() -> None:
    raw = {**NORMAL, "timeSinceLastTxnMin": None, "distanceFromLastTxn": None}
    assert reason_text("travel_speed", raw, 0.5) == "No earlier payment in the last 25 hours"
    assert reason_text("is_new_device", raw, 0.5) == "Known device"

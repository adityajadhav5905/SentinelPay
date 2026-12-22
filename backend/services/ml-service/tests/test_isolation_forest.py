"""
Tests for the Isolation Forest rebuild.

    cd backend/services/ml-service
    py -m pytest -q
"""
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from src.config import get_settings
from src.ml.dataset import load_dataset
from src.ml.detector import IsolationForestDetector, MODEL_FAMILY
from src.ml.evaluation import at_threshold, rules_score
from src.ml.features import FEATURE_NAMES, MAX_GAP_MIN, apply_one_sided, build_matrix, fit_one_sided

HEADER = (
    "CLIENT_ID,TX_DATETIME,AMOUNT,MERCHANT_ID,MCC,HighRiskMCC,Category,x_client,y_client,"
    "x_merchant,y_merchant,channel,currency,device_id,is_fraud,scenario_1_flag,scenario_2_flag,"
    "scenario_3_flag,scenario_4_flag,visit_count,hour,scenario_5_flag,geo_distance,scenario_6_flag,"
    "scenario_7_flag,day_of_week,is_weekend,is_local,time_since_last_txn"
)


def _row(ts: str, amount: float, merchant: int, mx: float, device: str, client: float = 0.0,
         channel: str = "POS", currency: str = "USD", fraud: int = 0) -> str:
    hour = int(ts[11:13])
    return (
        f"{client},{ts},{amount},{merchant},5411,False,Grocery Stores,10,10,{mx},10,{channel},"
        f"{currency},{device},{fraud},0,0,0,0,0,{hour},0,0,0,{fraud},0,False,True,-1.0"
    )


@pytest.fixture
def tiny_csv(tmp_path: Path) -> Path:
    rows = [
        _row("2024-01-01 10:00:00", 100, 1, 10, "dev_a"),
        _row("2024-01-01 10:30:00", 50, 1, 10, "dev_a"),
        _row("2024-01-01 12:00:00", 150, 2, 40, "dev_a"),
        # 26 h later: previous payment is outside the 25 h history window
        _row("2024-01-02 14:00:00", 300, 1, 10, "dev_b", channel="Web", currency="EUR", fraud=1),
        # another customer at the same time, must not affect customer 0
        _row("2024-01-01 10:15:00", 999, 1, 10, "dev_z", client=1.0),
    ]
    path = tmp_path / "tiny.csv"
    path.write_text(HEADER + "\n" + "\n".join(rows) + "\n", encoding="utf-8")
    return path


def test_replay_matches_context_engine(tiny_csv: Path) -> None:
    d = load_dataset(str(tiny_csv))
    c0 = d[d.customer == 0].reset_index(drop=True)

    assert c0.txCount1h.tolist() == [0, 1, 0, 0]
    assert c0.amount24h.tolist() == [0, 100, 150, 0]  # 4th: earlier payments are > 24 h old
    assert c0.visitCount.tolist() == [0, 1, 0, 0]
    assert c0.timeSinceLastTxnMin.iloc[0] != c0.timeSinceLastTxnMin.iloc[0]  # NaN, no history
    assert c0.timeSinceLastTxnMin.iloc[1] == pytest.approx(30)
    assert c0.timeSinceLastTxnMin.iloc[2] == pytest.approx(90)
    assert np.isnan(c0.timeSinceLastTxnMin.iloc[3])  # 26 h gap > 25 h kept by ingestion
    assert c0.distanceFromLastTxn.iloc[2] == pytest.approx(30)
    assert c0.amountToAvgRatio.tolist() == pytest.approx([1.0, 0.5, 2.0, 300 / 100])
    # dev_a first seen at 10:00 on day 1: new for 24 h; dev_b new on first use
    assert c0.isNewDevice.tolist() == [True, True, True, True]
    assert c0.geoDistance.iloc[2] == pytest.approx(30)
    assert c0.is_fraud.tolist() == [0, 0, 0, 1]
    assert c0.S7.tolist() == [0, 0, 0, 1]


def test_build_matrix_fills_missing_history() -> None:
    raw = pd.DataFrame([{
        "amount": 100.0, "amountToAvgRatio": 2.0, "txCount1h": 3, "amount24h": 500.0,
        "geoDistance": 40.0, "distanceFromLastTxn": None, "timeSinceLastTxnMin": None,
        "visitCount": 1, "isNewDevice": True, "hour": 3, "isNight": True,
        "highRiskMcc": False, "channel": "Web", "currency": "GBP",
    }])
    x = build_matrix(raw).iloc[0]
    assert list(build_matrix(raw).columns) == FEATURE_NAMES
    assert x.log_minutes_since_last == pytest.approx(np.log1p(MAX_GAP_MIN))
    assert x.distance_from_last == 0 and x.travel_speed == 0
    assert x.is_online == 1 and x.is_foreign_currency == 1 and x.is_new_device == 1


def test_one_sided_pins_only_the_safe_side() -> None:
    genuine = pd.DataFrame({"tx_count_1h": [1.0, 2.0, 3.0], "log_minutes_since_last": [1.0, 3.0, 5.0],
                            "log_amount": [1.0, 2.0, 9.0], "is_night": [0.0, 0.0, 1.0]})
    bounds = fit_one_sided(genuine)
    assert set(bounds) == {"tx_count_1h", "log_minutes_since_last"}  # amount is two-sided, night binary
    x = apply_one_sided(pd.DataFrame({"tx_count_1h": [0.0, 9.0], "log_minutes_since_last": [7.0, 0.5],
                                      "log_amount": [0.1, 0.1], "is_night": [0.0, 1.0]}), bounds)
    assert x.tx_count_1h.tolist() == [2.0, 9.0]  # quiet raised to median, burst kept
    assert x.log_minutes_since_last.tolist() == [3.0, 0.5]  # long gap capped, quick kept
    assert x.log_amount.tolist() == [0.1, 0.1]


def test_rules_baseline_matches_console_signals() -> None:
    raw = pd.DataFrame([
        # new device (high) + night (medium)
        {"amountToAvgRatio": 1.0, "timeSinceLastTxnMin": None, "distanceFromLastTxn": None,
         "geoDistance": 10, "isNewDevice": True, "txCount1h": 0, "isNight": True, "visitCount": 0},
        # nothing unusual
        {"amountToAvgRatio": 1.0, "timeSinceLastTxnMin": 60, "distanceFromLastTxn": 5,
         "geoDistance": 10, "isNewDevice": False, "txCount1h": 1, "isNight": False, "visitCount": 0},
        # impossible travel (high) + amount 2x (medium)
        {"amountToAvgRatio": 2.0, "timeSinceLastTxnMin": 5, "distanceFromLastTxn": 95,
         "geoDistance": 10, "isNewDevice": False, "txCount1h": 1, "isNight": False, "visitCount": 0},
    ])
    assert rules_score(raw).tolist() == [1.5, 0.0, 1.5]


def test_at_threshold_counts() -> None:
    y = np.array([1, 1, 0, 0, 0])
    s = np.array([0.9, 0.2, 0.8, 0.1, 0.1])
    m = at_threshold(y, s, 0.5)
    assert (m["tp"], m["fp"], m["fn"], m["tn"]) == (1, 1, 1, 2)
    assert m["precision"] == 0.5 and m["recall"] == 0.5


# --- tests that need the trained model (skipped if it has not been trained) ---

ACTIVE = get_settings().ml_models_dir / MODEL_FAMILY / "ACTIVE"
needs_model = pytest.mark.skipif(not ACTIVE.exists(), reason="no trained model; run scripts/train_isolation_forest.py")


@pytest.fixture(scope="module")
def detector() -> IsolationForestDetector:
    d = IsolationForestDetector()
    d.load(get_settings().ml_models_dir)
    return d


NORMAL = {
    "amount": 90.0, "amountToAvgRatio": 0.9, "txCount1h": 2, "amount24h": 1800.0,
    "geoDistance": 20.0, "distanceFromLastTxn": 15.0, "timeSinceLastTxnMin": 30.0,
    "visitCount": 0, "isNewDevice": False, "hour": 14, "isNight": False,
    "highRiskMcc": False, "channel": "POS", "currency": "USD",
}


@needs_model
def test_live_score_equals_training_score(detector: IsolationForestDetector) -> None:
    x = build_matrix(pd.DataFrame([NORMAL]), detector.metadata["features"])
    x = apply_one_sided(x, detector.metadata["one_sided"])
    expected = float(-detector._model.score_samples(x)[0])
    assert detector.score_transaction(NORMAL).score == pytest.approx(expected, abs=1e-4)


@needs_model
def test_suspicious_payment_scores_higher(detector: IsolationForestDetector) -> None:
    bad = {**NORMAL, "isNewDevice": True, "hour": 3, "isNight": True,
           "channel": "Web", "currency": "EUR", "geoDistance": 95.0}
    normal, suspicious = detector.score_transaction(NORMAL), detector.score_transaction(bad)
    assert normal.severity == "LOW"
    assert suspicious.severity in ("MEDIUM", "HIGH")
    assert suspicious.score > normal.score
    assert "NIGHT" in suspicious.flags and "NEW_DEVICE" in suspicious.flags
    assert suspicious.explanation


@needs_model
def test_customer_with_no_recent_history_is_not_flagged(detector: IsolationForestDetector) -> None:
    quiet = {**NORMAL, "txCount1h": 0, "amount24h": 0.0, "visitCount": 0,
             "timeSinceLastTxnMin": None, "distanceFromLastTxn": None}
    assert detector.score_transaction(quiet).severity == "LOW"


@needs_model
def test_tiny_amount_is_explained_as_small(detector: IsolationForestDetector) -> None:
    tiny = {**NORMAL, "amount": 1.0, "amountToAvgRatio": 0.01}
    result = detector.score_transaction(tiny)
    assert "SMALL_AMOUNT" in result.flags or "BELOW_USUAL_AMOUNT" in result.flags


@needs_model
def test_missing_fields_are_rejected(detector: IsolationForestDetector) -> None:
    with pytest.raises(ValueError):
        detector.score_transaction({"amount": 10})


@needs_model
def test_api_score_and_health(detector: IsolationForestDetector, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.api.routes as routes
    from src.main import app

    monkeypatch.setattr(routes, "get_detector", lambda: detector)
    client = TestClient(app)  # no lifespan: Kafka is not started
    health = client.get("/v1/health").json()
    assert health["status"] == "healthy" and health["model_version"] == detector.version
    r = client.post("/v1/score", json=NORMAL)
    assert r.status_code == 200 and r.json()["flagged"] is False
    info = client.get("/v1/model").json()
    assert info["features"] == detector.metadata["features"]


@needs_model
def test_values_outside_the_genuine_range_are_high(detector: IsolationForestDetector) -> None:
    spike = {**NORMAL, "amount": 900.0, "amountToAvgRatio": 10.0}
    night = {**NORMAL, "hour": 3, "isNight": True}
    assert detector.score_transaction(spike).severity == "HIGH"
    assert detector.score_transaction(night).severity == "HIGH"

"""Tests for the feedback loop: labelled live payments and the retraining job."""
import json
from pathlib import Path

import pytest

from src.ml.feedback import load_feedback
from src.ml.features import RAW_FIELDS, build_matrix
from src.ml.retrain import RetrainJob


def _payment(tx_id: str, label: str | None, **over) -> dict:
    row = {
        "txId": tx_id, "timestamp": "2026-12-22T10:00:00Z", "label": label, "labelSource": "ANALYST",
        "amount": 50.0, "amountToAvgRatio": 1.2, "txCount1h": 1, "amount24h": 120.0, "geoDistance": 12.0,
        "distanceFromLastTxn": None, "timeSinceLastTxnMin": None, "visitCount": 0, "isNewDevice": False,
        "hour": 14, "isNight": False, "highRiskMcc": False, "channel": "POS", "currency": "USD",
    }
    row.update(over)
    return row


def _write(tmp_path: Path, rows: list[dict]) -> Path:
    path = tmp_path / "feedback.json"
    path.write_text(json.dumps({"exportedAt": "2026-12-22T10:05:00Z", "rows": rows}), encoding="utf-8")
    return path


def test_labels_become_targets_and_bad_rows_are_skipped(tmp_path: Path) -> None:
    rows = [
        _payment("tx_1", "FRAUD", channel="Web", currency="EUR"),
        _payment("tx_2", "GENUINE", labelSource="CUSTOMER"),
        _payment("tx_3", "MAYBE"),  # unknown label
        _payment("tx_1", "GENUINE"),  # duplicate txId
        {k: v for k, v in _payment("tx_4", "FRAUD").items() if k != "txCount1h"},  # missing feature
        _payment("tx_5", "FRAUD", amount=None),  # null feature that may not be null
    ]
    fb = load_feedback(_write(tmp_path, rows))
    assert fb.tx_ids == ["tx_1", "tx_2"]
    assert list(fb.y) == [1, 0]
    assert fb.sources == ["ANALYST", "CUSTOMER"]
    assert (fb.fraud, fb.genuine, fb.skipped) == (1, 1, 4)
    assert list(fb.raw.columns) == RAW_FIELDS


def test_live_rows_build_the_same_features_as_the_dataset(tmp_path: Path) -> None:
    fb = load_feedback(_write(tmp_path, [_payment("tx_1", "FRAUD", channel="Web", currency="EUR")]))
    X = build_matrix(fb.raw)
    assert X.loc[0, "is_online"] == 1.0
    assert X.loc[0, "is_foreign_currency"] == 1.0
    assert X.loc[0, "travel_speed"] == 0.0  # no earlier payment


def test_retrain_refuses_without_labels_or_dataset(tmp_path: Path) -> None:
    job = RetrainJob(tmp_path / "models", tmp_path / "missing.csv", on_activated=lambda v: None)
    with pytest.raises(ValueError):
        job.start([], "admin")
    with pytest.raises(RuntimeError, match="dataset"):
        job.start([_payment("tx_1", "FRAUD")], "admin")
    assert job.status()["status"] == "idle"

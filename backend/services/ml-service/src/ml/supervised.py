"""
XGBoost helpers shared by training and (later) live scoring.

Input = the Isolation Forest features + `anomaly_score` from the active Isolation
Forest (CLAUDE.md section 4: the forest's score is an input feature, not a vote).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

ANOMALY_FEATURE = "anomaly_score"


def correct_for_weighting(p: np.ndarray, scale_pos_weight: float) -> np.ndarray:
    """
    Turns a probability from a model trained with scale_pos_weight back into a real
    fraud probability. Weighting fraud rows by w multiplies the model's odds by w,
    so the true odds are the model's odds divided by w.
    """
    p = np.clip(np.asarray(p, dtype=float), 1e-12, 1 - 1e-12)
    odds = p / (1 - p) / scale_pos_weight
    return odds / (1 + odds)


def top_reasons(contribs: np.ndarray, feature_names: list[str], k: int = 5) -> list[list[dict]]:
    """
    Top-k features per row by TreeSHAP contribution (log-odds), largest push towards
    fraud first. `contribs` is booster.predict(..., pred_contribs=True): one column per
    feature plus a final bias column.
    """
    out = []
    for row in contribs[:, :-1]:
        order = np.argsort(-row)[:k]
        out.append([
            {"feature": feature_names[i], "shap": round(float(row[i]), 4)}
            for i in order if row[i] > 0
        ])
    return out


def mean_abs_shap(contribs: np.ndarray, feature_names: list[str]) -> dict:
    vals = np.abs(contribs[:, :-1]).mean(axis=0)
    order = np.argsort(-vals)
    return {feature_names[i]: round(float(vals[i]), 4) for i in order}


def with_anomaly_score(X: pd.DataFrame, anomaly_score: np.ndarray) -> pd.DataFrame:
    X = X.copy()
    X[ANOMALY_FEATURE] = anomaly_score
    return X

"""
Evaluation helpers (CLAUDE.md section 5: PR-AUC is the main metric, accuracy is not used).
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, roc_auc_score, roc_curve

SCENARIOS = [f"S{i}" for i in range(1, 8)]


def recall_at_fpr(y: np.ndarray, score: np.ndarray, fpr_target: float) -> float:
    fpr, tpr, _ = roc_curve(y, score)
    return float(np.interp(fpr_target, fpr, tpr))


def threshold_for_fpr(genuine_scores: np.ndarray, fpr_target: float) -> float:
    """Score cut-off that flags `fpr_target` of genuine payments."""
    return float(np.quantile(genuine_scores, 1.0 - fpr_target))


def at_threshold(y: np.ndarray, score: np.ndarray, threshold: float) -> dict:
    flagged = score >= threshold
    tp = int(np.sum(flagged & (y == 1)))
    fp = int(np.sum(flagged & (y == 0)))
    fn = int(np.sum(~flagged & (y == 1)))
    tn = int(np.sum(~flagged & (y == 0)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "threshold": round(float(threshold), 6),
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "fpr": round(fp / (fp + tn) if fp + tn else 0.0, 4),
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
    }


def ranking_metrics(y: np.ndarray, score: np.ndarray) -> dict:
    return {
        "pr_auc": round(float(average_precision_score(y, score)), 4),
        "roc_auc": round(float(roc_auc_score(y, score)), 4),
        "recall_at_1pct_fpr": round(recall_at_fpr(y, score, 0.01), 4),
        "recall_at_5pct_fpr": round(recall_at_fpr(y, score, 0.05), 4),
        "fraud_rate": round(float(np.mean(y)), 5),
        "rows": int(len(y)),
        "fraud": int(np.sum(y)),
    }


def per_scenario_recall(frame: pd.DataFrame, flagged: np.ndarray) -> dict:
    """Recall per labelled fraud scenario. A row can carry more than one scenario flag."""
    out = {}
    for s in SCENARIOS:
        mask = frame[s].to_numpy() == 1
        n = int(mask.sum())
        out[s] = {"fraud": n, "caught": int(flagged[mask].sum()), "recall": round(float(flagged[mask].mean()), 4) if n else None}
    return out


def rules_score(raw: pd.DataFrame) -> np.ndarray:
    """
    Rules-only baseline: the console's risk-signal rules
    (analytics-service/src/services/signals.ts), scored as
    number of 'high' signals + 0.5 x number of 'medium' signals.
    A transaction is flagged by the rules when it has at least one 'high' signal (score >= 1).
    """
    ratio = raw["amountToAvgRatio"].astype(float)
    gap = pd.to_numeric(raw["timeSinceLastTxnMin"], errors="coerce")
    dist_last = pd.to_numeric(raw["distanceFromLastTxn"], errors="coerce")
    geo = raw["geoDistance"].astype(float)

    high = (
        raw["isNewDevice"].astype(bool).astype(int)
        + (ratio >= 3).astype(int)
        + (raw["txCount1h"].astype(float) >= 5).astype(int)
        + ((dist_last >= 90) & (gap <= 15)).fillna(False).astype(int)
        + (geo >= 90).astype(int)
    )
    medium = (
        ((ratio >= 1.6) & (ratio < 3)).astype(int)
        + raw["isNight"].astype(bool).astype(int)
        + (raw["visitCount"].astype(float) >= 2).astype(int)
    )
    return (high + 0.5 * medium).to_numpy(dtype=float)

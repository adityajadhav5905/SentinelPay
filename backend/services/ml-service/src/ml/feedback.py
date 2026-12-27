"""
Labelled live payments (the feedback loop, CLAUDE.md section 1: "analyst feedback retrains the model").

The admin service exports every live payment that has a label and sends the file to the
ML service, which passes it to scripts/train_xgboost.py --feedback:

    {
      "exportedAt": "...",
      "rows": [
        {"txId": "...", "timestamp": "...", "label": "FRAUD" | "GENUINE",
         "labelSource": "ANALYST" | "CUSTOMER",
         "amount": ..., "amountToAvgRatio": ..., ... every field in features.RAW_FIELDS}
      ]
    }

A label comes from an analyst (analystLabel) or, when no analyst labelled the payment, from
the customer's reply to the "Was this you?" alert (NO = fraud, YES = genuine). The simulator's
ground truth (simIsFraud) is never exported: it would be cheating.

The raw fields are the ones ingestion computed live, so build_matrix() turns them into the
same features as the dataset replay.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from src.ml.features import raw_from_transaction

LABELS = {"FRAUD": 1, "GENUINE": 0}


@dataclass
class Feedback:
    raw: pd.DataFrame  # one row per payment, RAW_FIELDS columns
    y: np.ndarray  # 1 = fraud, 0 = genuine
    tx_ids: list[str]
    sources: list[str]
    exported_at: str | None
    sha256: str
    skipped: int  # rows without a usable label or feature

    @property
    def fraud(self) -> int:
        return int(self.y.sum())

    @property
    def genuine(self) -> int:
        return int(len(self.y) - self.y.sum())


def load_feedback(path: Path) -> Feedback:
    data = path.read_bytes()
    doc = json.loads(data.decode("utf-8"))
    rows, ys, ids, sources = [], [], [], []
    skipped = 0
    seen: set[str] = set()
    for r in doc.get("rows", []):
        label = LABELS.get(r.get("label"))
        tx_id = r.get("txId")
        if label is None or not tx_id or tx_id in seen:
            skipped += 1
            continue
        try:
            raw = raw_from_transaction(r)
        except ValueError:
            skipped += 1
            continue
        if any(raw[f] is None for f in raw if f not in ("timeSinceLastTxnMin", "distanceFromLastTxn")):
            skipped += 1  # only these two may be null (no earlier payment)
            continue
        seen.add(tx_id)
        rows.append(raw)
        ys.append(label)
        ids.append(tx_id)
        sources.append(str(r.get("labelSource") or "ANALYST"))
    return Feedback(
        raw=pd.DataFrame(rows),
        y=np.asarray(ys, dtype=int),
        tx_ids=ids,
        sources=sources,
        exported_at=doc.get("exportedAt"),
        sha256=hashlib.sha256(data).hexdigest(),
        skipped=skipped,
    )

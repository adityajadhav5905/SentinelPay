"""
Offline replay of dataset/FraudX_SimS.csv into the raw fields ingestion computes live.

Every context field is computed the way the ingestion Context Engine computes it
(backend/services/ingestion-service/src/services/context.service.ts), using only
the customer's EARLIER payments (strictly before the payment's own timestamp):

    txCount1h            payments in the previous hour
    amount24h            total amount in the previous 24 h
    visitCount           payments at the same merchant in the previous 24 h
    timeSinceLastTxnMin  minutes since the previous payment (null if none within 25 h)
    distanceFromLastTxn  map distance from the previous payment's merchant
    isNewDevice          device first used by this customer less than 24 h ago
    amountToAvgRatio     amount / mean of the customer's earlier amounts
                         (1.0 for a customer's first payment)

geoDistance, hour, isNight, highRiskMcc, channel and currency come from the row
itself, as in ingestion. The dataset's own visit_count and time_since_last_txn
columns are not used (the latter is broken in the file).

Labels (is_fraud, scenario flags) are carried along for evaluation only and are
never used to compute a feature.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

HOUR_MS = 3_600_000
DAY_MS = 24 * HOUR_MS
KEEP_MS = 25 * HOUR_MS
LOCAL_NIGHT_END = 6  # ingestion: isNight = hour < 6

SCENARIO_COLUMNS = [f"scenario_{i}_flag" for i in range(1, 8)]

_USECOLS = [
    "CLIENT_ID", "TX_DATETIME", "AMOUNT", "MERCHANT_ID", "HighRiskMCC",
    "x_client", "y_client", "x_merchant", "y_merchant", "channel", "currency",
    "device_id", "hour", "is_fraud", *SCENARIO_COLUMNS,
]


def load_dataset(csv_path: str) -> pd.DataFrame:
    """Reads the CSV and returns one row per payment with raw fields, labels and day."""
    df = pd.read_csv(csv_path, usecols=_USECOLS, parse_dates=["TX_DATETIME"])
    df["customer"] = df["CLIENT_ID"].round().astype(int)
    df["ts"] = df["TX_DATETIME"].astype("int64") // 1_000_000  # ms
    # Stable order: time, then file order, so ties are resolved the same way every run.
    df = df.reset_index(names="row").sort_values(["ts", "row"], kind="stable").reset_index(drop=True)

    n = len(df)
    tx_count_1h = np.zeros(n)
    amount_24h = np.zeros(n)
    visit_count = np.zeros(n)
    gap_min = np.full(n, np.nan)
    dist_last = np.full(n, np.nan)
    new_device = np.zeros(n, dtype=bool)
    amount_to_avg = np.ones(n)

    for _, idx in df.groupby("customer", sort=False).indices.items():
        idx = np.asarray(idx)  # already in time order
        ts = df["ts"].to_numpy()[idx]
        amt = df["AMOUNT"].to_numpy(dtype=float)[idx]
        mx = df["x_merchant"].to_numpy(dtype=float)[idx]
        my = df["y_merchant"].to_numpy(dtype=float)[idx]

        before = np.searchsorted(ts, ts, side="left")  # payments strictly earlier
        from_1h = np.searchsorted(ts, ts - HOUR_MS, side="right")  # ts > t - 1h
        from_24h = np.searchsorted(ts, ts - DAY_MS, side="left")  # ts >= t - 24h
        tx_count_1h[idx] = before - from_1h

        csum = np.concatenate([[0.0], np.cumsum(amt)])
        amount_24h[idx] = csum[before] - csum[from_24h]
        with np.errstate(invalid="ignore", divide="ignore"):
            prior_mean = np.where(before > 0, csum[before] / np.maximum(before, 1), np.nan)
            amount_to_avg[idx] = np.where(before > 0, amt / prior_mean, 1.0)

        last = before - 1
        has_last = last >= 0
        last_safe = np.where(has_last, last, 0)
        gap_ms = np.where(has_last, ts - ts[last_safe], np.nan)
        # Ingestion trims history older than 25 h, so an older "last payment" is not seen.
        recent = has_last & (gap_ms <= KEEP_MS)
        gap_min[idx] = np.where(recent, gap_ms / 60_000, np.nan)
        dist_last[idx] = np.where(
            recent, np.hypot(mx - mx[last_safe], my - my[last_safe]), np.nan
        )

        # Same merchant in the previous 24 h, and device first-seen time.
        sub = df.iloc[idx]
        for col, target in (("MERCHANT_ID", "visit"), ("device_id", "device")):
            for _, gidx in sub.groupby(col, sort=False).indices.items():
                gidx = np.asarray(gidx)
                gts = ts[gidx]
                pos = idx[gidx]
                if target == "visit":
                    g_before = np.searchsorted(gts, gts, side="left")
                    g_from = np.searchsorted(gts, gts - DAY_MS, side="left")
                    visit_count[pos] = g_before - g_from
                else:
                    new_device[pos] = (gts - gts[0]) < DAY_MS

    geo = np.hypot(df["x_client"] - df["x_merchant"], df["y_client"] - df["y_merchant"])
    out = pd.DataFrame({
        "customer": df["customer"],
        "ts": df["ts"],
        "day": df["TX_DATETIME"].dt.day,
        "amount": df["AMOUNT"].astype(float),
        "amountToAvgRatio": amount_to_avg,
        "txCount1h": tx_count_1h,
        "amount24h": amount_24h,
        "geoDistance": geo,
        "distanceFromLastTxn": dist_last,
        "timeSinceLastTxnMin": gap_min,
        "visitCount": visit_count,
        "isNewDevice": new_device,
        "hour": df["hour"].astype(int),
        "isNight": df["hour"].astype(int) < LOCAL_NIGHT_END,
        "highRiskMcc": df["HighRiskMCC"].astype(str).str.lower() == "true",
        "channel": df["channel"].astype(str),
        "currency": df["currency"].astype(str),
        "is_fraud": df["is_fraud"].astype(int),
    })
    for i, col in enumerate(SCENARIO_COLUMNS, start=1):
        out[f"S{i}"] = df[col].astype(int)
    return out

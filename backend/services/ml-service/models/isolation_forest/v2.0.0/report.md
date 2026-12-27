# Isolation Forest v2.0.0

Trained 2026-12-20T10:33:40+00:00 on `FraudX_SimS.csv` (713,995 rows, 2,102 fraud).

Split by day of January 2024: warmup days 1-1 (23,731 rows), train days 2-21 (476,261 rows), validation days 22-26 (118,144 rows), test days 27-31 (95,859 rows). Fitted on genuine training rows only.

Features (14): `log_amount`, `log_amount_to_avg`, `tx_count_1h`, `log_amount_24h`, `geo_distance`, `distance_from_last`, `log_minutes_since_last`, `travel_speed`, `visit_count_24h`, `is_new_device`, `is_night`, `high_risk_mcc`, `is_online`, `is_foreign_currency`

One-sided features (safe side pinned to the genuine training median): `tx_count_1h` (raised to 2.000), `log_amount_24h` (raised to 7.765), `geo_distance` (raised to 49.939), `distance_from_last` (raised to 49.011), `log_minutes_since_last` (capped at 2.970), `travel_speed` (raised to 2.477), `visit_count_24h` (raised to 0.000)

Outside the genuine range (a value above every genuine training payment, or a yes/no signal found in under 0.1% of genuine payments) is HIGH: 29 genuine and 16 fraud validation payments, 29 genuine and 21 fraud test payments.

Cut-offs chosen on validation: MEDIUM >= 0.5568 (2.0% of genuine flagged), HIGH >= 0.6093 (0.5%).

## Test days

Precision, recall, F1 and FPR are at the flag cut-off (MEDIUM for the forest, one 'high' console signal for the rules).

| Model | PR-AUC | ROC-AUC | Recall at 5% FPR | Precision | Recall | F1 | FPR |
|---|---|---|---|---|---|---|---|
| Rules only (console signals) | 0.0036 | 0.5607 | 0.0886 | 0.0040 | 0.2138 | 0.0078 | 0.1621 |
| Isolation Forest v2.0.0 | 0.0951 | 0.9289 | 0.6828 | 0.0517 | 0.4448 | 0.0926 | 0.0248 |

Forest score alone on the test days: PR-AUC 0.0527, recall at 5% FPR 0.6724.

Validation, for reference: PR-AUC 0.0865, recall at 5% FPR 0.6928.

## Recall per fraud scenario (test days)

| Scenario | Fraud rows | Isolation Forest | Rules only |
|---|---|---|---|
| S1 | 8 | 0.750 | 0.625 |
| S2 | 1 | 1.000 | 1.000 |
| S3 | 6 | 0.167 | 0.167 |
| S4 | 14 | 1.000 | 0.214 |
| S5 | 19 | 0.842 | 0.316 |
| S6 | 0 | not in test days | not in test days |
| S7 | 248 | 0.383 | 0.202 |

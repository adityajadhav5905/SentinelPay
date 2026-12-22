# XGBoost v1.0.0 (Isolation Forest + XGBoost)

Trained 2026-12-20T11:05:29+00:00 on `FraudX_SimS.csv` (713,995 rows, 2,102 fraud). Uses the anomaly score of Isolation Forest v2.0.0 as a feature.

Split by day of January 2024: warmup days 1-1 (23,731 rows), train days 2-21 (476,261 rows), validation days 22-26 (118,144 rows), test days 27-31 (95,859 rows). Training rows get out-of-fold anomaly scores (forests fitted on the other day blocks).

Settings: depth 6, min_child_weight 5, 128 trees (early stopping on validation PR-AUC), learning rate 0.05, scale_pos_weight 324.315.

Probabilities are corrected for scale_pos_weight. Mean P(fraud) on the test days 0.0020 against a fraud rate of 0.0030.

Cut-offs chosen on validation: MEDIUM >= 0.0184 (2.0% of genuine payments), HIGH >= 0.0726 (0.5%).

## Test days

Every model's flag cut-off flags the same share of genuine validation payments as MEDIUM above (the rules flag on one 'high' console signal).

| Model | PR-AUC | ROC-AUC | Recall at 5% FPR | Precision | Recall | F1 | FPR |
|---|---|---|---|---|---|---|---|
| Rules only (console signals, flag = one high signal) | 0.0036 | 0.5607 | 0.0886 | 0.0040 | 0.2138 | 0.0078 | 0.1621 |
| Logistic Regression | 0.1082 | 0.9538 | 0.9034 | 0.0624 | 0.5621 | 0.1123 | 0.0256 |
| KNN (k=3, reference paper) | 0.0487 | 0.7680 | 0.5699 | 0.0634 | 0.5586 | 0.1138 | 0.0251 |
| Isolation Forest v2.0.0 only | 0.0951 | 0.9289 | 0.6828 | 0.0517 | 0.4448 | 0.0926 | 0.0248 |
| XGBoost only (no anomaly score) | 0.1484 | 0.9578 | 0.8966 | 0.0864 | 0.7759 | 0.1555 | 0.0249 |
| Isolation Forest + XGBoost (proposed) | 0.1763 | 0.9607 | 0.9000 | 0.0833 | 0.7448 | 0.1499 | 0.0249 |
| Isolation Forest + XGBoost, without channel/currency | 0.1528 | 0.9594 | 0.9000 | 0.0841 | 0.7655 | 0.1515 | 0.0253 |

KNN prediction time: 0.666 ms per transaction (fitted on all training fraud + 100,000 genuine rows).

Fraud amount on the test days: 35,571.54; flagged at MEDIUM: 28,569.10 (80.3%).

## Recall per fraud scenario at MEDIUM (test days)

| Scenario | Fraud rows | Recall |
|---|---|---|
| S1 | 8 | 0.875 |
| S2 | 1 | 1.000 |
| S3 | 6 | 0.333 |
| S4 | 14 | 0.929 |
| S5 | 19 | 1.000 |
| S6 | 0 | not in test days |
| S7 | 248 | 0.722 |

## SHAP: mean |contribution| on the test days (log-odds)

| Feature | Mean abs SHAP |
|---|---|
| `anomaly_score` | 1.9656 |
| `geo_distance` | 0.9731 |
| `is_online` | 0.6411 |
| `is_foreign_currency` | 0.4289 |
| `log_amount` | 0.3116 |
| `log_amount_24h` | 0.2604 |
| `travel_speed` | 0.2507 |
| `log_amount_to_avg` | 0.2211 |
| `distance_from_last` | 0.2124 |
| `log_minutes_since_last` | 0.2104 |
| `tx_count_1h` | 0.0863 |
| `high_risk_mcc` | 0.0778 |
| `is_new_device` | 0.0668 |
| `is_night` | 0.0311 |
| `visit_count_24h` | 0.0257 |

## Example reasons for caught fraud (test days)

- S1/S7, P(fraud) 0.027: `anomaly_score` +1.98, `is_night` +1.93, `is_foreign_currency` +0.72, `log_minutes_since_last` +0.56, `log_amount_to_avg` +0.18
- S1, P(fraud) 0.323: `anomaly_score` +1.80, `is_night` +1.56, `log_minutes_since_last` +0.87, `is_online` +0.69, `is_foreign_currency` +0.50
- S1, P(fraud) 0.032: `is_night` +2.06, `anomaly_score` +1.40, `is_online` +0.85, `log_minutes_since_last` +0.77, `tx_count_1h` +0.10
- S1/S4/S5, P(fraud) 0.347: `anomaly_score` +2.17, `is_night` +1.35, `log_minutes_since_last` +0.77, `is_online` +0.73, `log_amount` +0.52
- S4, P(fraud) 0.174: `anomaly_score` +1.81, `is_night` +1.52, `is_foreign_currency` +0.86, `log_minutes_since_last` +0.61, `geo_distance` +0.27

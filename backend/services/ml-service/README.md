# ML service (`ml-service`)

Scores every payment with the Isolation Forest + XGBoost hybrid and publishes the results to Kafka.

```
ingestion ──► Kafka "transactions" ──► ml-service ──┬─► Kafka "scores"    ──► analytics (stores both results, console)
              (Transaction row with                 │   (every payment: forest score and severity,
               Context Engine features)             │    XGBoost probability, risk level, expected loss, SHAP reasons)
                                                    └─► Kafka "anomalies"
                                                        (forest MEDIUM / HIGH only; no service reads it any more)
```

Customer and staff alerts no longer come from this service. Analytics routes each payment from the `scores` event (APPROVED / FLAGGED / BLOCKED) and publishes the decision on `decisions`, which the notification service reads. The `anomalies` topic is still published so it can be watched in Kafka UI.

For each payment the forest runs first; its anomaly score is then one of XGBoost's inputs. If no XGBoost model is loaded, the service still runs and the `scores` event carries the forest result only.

- **Python 3.11+**, FastAPI, scikit-learn, confluent-kafka. No database or Redis: ingestion already computes the per-customer context features and sends them on the event.
- **Port 8000.** Started by `npm run dev` (or `npm run dev:ml`) from the repo root.

## How the model is built

`scripts/train_isolation_forest.py` follows CLAUDE.md section 5:

1. **Replay the dataset** (`src/ml/dataset.py`). `dataset/FraudX_SimS.csv` is replayed in time order. Each payment's context fields are computed exactly as the ingestion Context Engine does live, from the customer's **earlier** payments only (velocity in 1 h, amount in 24 h, visits to the merchant in 24 h, time and distance since the last payment, new device, amount ÷ average).
2. **Build features** (`src/ml/features.py`). The same function turns raw fields into model features for training and for live scoring, so the two cannot drift apart.
3. **Split by time** (January 2024):
   - day 1 is warm-up (history only)
   - days 2 to 21 train
   - days 22 to 26 validation
   - days 27 to 31 test
4. **Fit** the forest on **genuine training rows only**. Velocity and distance features are **one-sided**: values on the safe side (a quiet customer, a long gap since the last payment) are pinned to the genuine training median. Otherwise a customer with no recent payments would look extreme, because the dataset's customers pay about 24 times a day.
5. **Cut-offs.** MEDIUM and HIGH are set on validation so that 2% and 0.5% of genuine payments are flagged.
6. **Evaluate on the test days** with PR-AUC (main metric), ROC-AUC, recall at 5% FPR, precision, recall, F1 and recall per fraud scenario. The rules-only baseline is the console's own signal rules.
7. **Save a new version:** `models/isolation_forest/<version>/` with `model.joblib`, `metadata.json` (features, settings, dataset hash, cut-offs, metrics, genuine reference distribution) and `report.md`. `models/isolation_forest/ACTIVE` names the version the service loads.

```powershell
cd backend\services\ml-service
py scripts\train_isolation_forest.py                 # new version, made active
py scripts\train_isolation_forest.py --no-activate   # new version, current one stays active
py scripts\train_isolation_forest.py --help          # all options
py -m pytest -q                                      # tests
```

Restart the service after training to load the new active version. The trained model is committed, so the dataset is only needed to train again.

## XGBoost (scores live traffic)

`scripts/train_xgboost.py` (`npm run ml:train:xgb`) trains the supervised half of the hybrid:

- **Inputs:** the same features as the forest, plus the forest's `anomaly_score`. The forest was fitted on the genuine training rows, so training rows get **out-of-fold** scores from forests fitted on the other day blocks. Validation and test rows use the active forest, exactly as live.
- **Training:** `scale_pos_weight` = non-fraud / fraud (about 324). Depth and min_child_weight are chosen on validation PR-AUC, with early stopping on validation.
- **Probabilities and cut-offs:** probabilities are corrected for the weighting, so P(fraud) x amount is an expected loss. MEDIUM and HIGH cut-offs are tuned on validation (2% and 0.5% of genuine payments). At `CLAUDE.md`'s starting point of 0.3 / 0.7 the model would catch 1.4% of fraud, because real fraud probabilities are small when fraud is 0.3% of payments.
- **SHAP:** TreeSHAP values come from XGBoost itself (`pred_contribs=True`).
- **Saved to** `models/xgboost/<version>/` (`model.json`, `metadata.json`, `report.md`). The metadata records which forest version it depends on.

Test days, v1.0.0. Every model flags the same 2% of genuine validation payments, except the rules.

| Model | PR-AUC | ROC-AUC | Recall at 5% FPR | Precision | Recall |
|---|---|---|---|---|---|
| Rules only | 0.004 | 0.561 | 0.09 | 0.004 | 0.21 |
| Logistic Regression | 0.108 | 0.954 | 0.90 | 0.062 | 0.56 |
| KNN (k=3, reference paper) | 0.049 | 0.768 | 0.57 | 0.063 | 0.56 |
| Isolation Forest only | 0.095 | 0.929 | 0.68 | 0.052 | 0.44 |
| XGBoost only | 0.148 | 0.958 | 0.90 | 0.086 | 0.78 |
| **Isolation Forest + XGBoost** | **0.176** | **0.961** | **0.90** | 0.083 | 0.74 |

These come from a single training run (one random seed), so small gaps may be noise. Without channel and currency in XGBoost's own inputs, the hybrid still reaches PR-AUC 0.153. The forest score it uses was itself computed with channel and currency, so that run does not fully remove them.

## Retraining from labels (feedback loop)

Analysts label payments FRAUD or GENUINE in the console, and customers answer the "Was this you?" alert. An admin presses **Retrain fraud model** on the Models page:

1. The admin service exports every labelled live payment: the analyst's label, or the customer's reply (NO = fraud, YES = genuine) where no analyst labelled it. The simulator's ground truth is never exported.
2. The ML service saves the file and runs `scripts/train_xgboost.py --feedback <file> --gate --skip-knn` in a separate process (about 5 minutes; live scoring keeps running).
3. The labelled payments are added to the **training** rows only, each with weight 10 (`--feedback-weight`; a dataset row weighs 1). Their anomaly score comes from the active forest, as when they were scored live. Validation and test stay the dataset's days 22-26 and 27-31, so the new version is measured on exactly the same payments as the old one.
4. **Gate:** the new version goes live only if its test PR-AUC is not below the active version's. It is then loaded straight away, with no restart. Either way it is saved, with the labels it used (`feedback.json`), the result on those labels (before and after), and the gate's decision in `metadata.json` and `report.md`.
5. Any saved XGBoost version can be made live from the Models page (**Make live**), for example to roll back.

The dataset (`dataset/FraudX_SimS.csv`) must be present to retrain. Baselines are trained on the dataset only; with `--skip-knn` the KNN row is copied from the active version, since KNN never sees the labels and would give the same result.

Test run (22 Dec 2026): 436 labels (135 fraud, all simulator fraud the model had approved, plus 301 genuine). The new version flagged all 135 at MEDIUM against 1 for v1.0.0, but it trained on those payments, so this only shows the labels were learnt. Its test-day PR-AUC was 0.1718 against 0.1763, so the gate kept v1.0.0 live. The simulator's fraud presets differ from the dataset's fraud (see Known limits), so learning them costs a little on the dataset's test days. The version was removed after the test.

## Score, severity and explanation

- **Score:** the Isolation Forest anomaly score s(x) from Liu et al. (2008), between 0 and 1. Higher means the payment is easier to isolate from genuine payments.
- **Severity:** LOW below the MEDIUM cut-off (not published), then MEDIUM, then HIGH. A payment **outside the genuine range** is HIGH whatever its score. That means a value above every genuine training payment (for example more than 2.9x the customer's average, or more than ₹506) or a yes/no signal found in under 0.1% of genuine payments (night-time). The forest handles these poorly: a feature that hardly varies in genuine data is almost never split on, and one extreme value among 14 features only shortens the isolation path a little. On the test days this rule flags 29 genuine and 21 fraud payments.
- **Explanation:** an Isolation Forest has no labels, so it cannot say why something is fraud. It lists the transaction's values that at most 5% of genuine training payments reach, rarest first. Examples: "Night-time payment (03:00)", "New device for this customer", "Paid in EUR". These go to the console as the explanation and flag codes.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/health` | `status` (`healthy` when a forest is loaded), `model_version`, `xgboost_version`, `kafka_connected` |
| GET | `/v1/model` | Active forest: features, split, cut-offs, validation and test metrics, live counters |
| GET | `/v1/xgboost` | Active XGBoost: settings, cut-offs, comparison with every baseline, SHAP ranking, live counters |
| GET | `/v1/models` | Every saved version of both models with its test PR-AUC and recall at 5% FPR |
| POST | `/v1/score` | Score one transaction from its raw fields with both models (testing; nothing is published) |
| POST | `/v1/xgboost/retrain` | Start a retraining run with labelled payments (`{rows, requestedBy}`, called by the admin service); 409 while one runs or without the dataset |
| GET | `/v1/xgboost/retrain` | The current or last run: status, result, log |
| POST | `/v1/xgboost/activate` | Make a saved XGBoost version live (`{version}`), without a restart |

Interactive docs: http://localhost:8000/docs

## Settings (shared `backend/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `KAFKA_BOOTSTRAP_SERVERS` | `localhost:9092` | Kafka broker |
| `KAFKA_TRANSACTIONS_TOPIC` | `transactions` | Input topic |
| `KAFKA_ANOMALIES_TOPIC` | `anomalies` | Forest MEDIUM / HIGH payments |
| `KAFKA_SCORES_TOPIC` | `scores` | Both results for every payment |
| `ML_MODELS_DIR` | `<service>/models` | Model store |
| `ML_MODEL_VERSION` | empty | Load this forest version instead of the one in `isolation_forest/ACTIVE` |
| `ML_XGBOOST_VERSION` | empty | Load this XGBoost version instead of the one in `xgboost/ACTIVE`. It must have been trained on the loaded forest version, or it is not loaded. |
| `ML_DATASET_PATH` | `<repo>/dataset/FraudX_SimS.csv` | Dataset used when retraining from the console |

## Known limits

- **Test-day results (v2.0.0):**

  | Method | PR-AUC | Recall at 5% FPR | Precision | Recall | FPR |
  |---|---|---|---|---|---|
  | Rules only (console signals) | 0.004 | 0.09 | 0.004 | 0.21 | 0.16 |
  | Forest score alone | 0.053 | 0.67 | | | |
  | Forest + range check (live rule) | 0.095 | 0.68 | 0.052 | 0.44 | 0.025 |

- **Channel dominates.** In this dataset about two thirds of fraud is online (Web or Mobile) and in a foreign currency, while 97% of genuine payments are in-store in USD. Without those two features the forest score is close to random (test PR-AUC 0.006, with the range check 0.039). Isolation Forest only knows what is unusual, not what is fraud; XGBoost (next step) learns from the labels.
- **Precision is low on its own** (about 5% at the MEDIUM cut-off) because fraud is 0.3% of payments. This is expected for an unsupervised score; it becomes an input to XGBoost.
- **Simulator check:** 400 normal payments spread over 3 hours plus every preset. Results:
  - 1% of normal payments were flagged
  - amount spike, S1, S4, S5 and S6 were all flagged; slicing 22 of 60
  - impossible travel, S7 and most S2/S3 were not flagged: these values are common among the dataset's genuine payments
  - the genuine-but-unusual purchase was flagged, the Isolation-Forest-alone false alarm that CLAUDE.md section 4 expects XGBoost to fix
- **Simulator check with XGBoost (v1.0.0, same 551 payments):**
  - 2 of 400 normal payments reached MEDIUM risk (the forest flagged 4); none reached HIGH
  - the genuine-but-unusual purchase stayed LOW (the forest alone flagged it)
  - S6 bot card testing: 21 of 45 MEDIUM; slicing 6 of 60; amount spike 1 of 3
  - S1 to S5, S7 and impossible travel stayed LOW. The simulator's presets are in-store payments in USD, while about two thirds of the dataset's fraud is online and in a foreign currency, so XGBoost has not learned to see them as fraud. Impossible travel cannot be learned from this dataset at all and needs a rule.
- **Scenario S6** (bot card testing) only occurs in the training days, so it cannot be measured on the test days.

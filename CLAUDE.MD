# SentinelPay: Project Context

## 0. Instructions for Claude Code

- This is a **final year engineering project**. Before writing any code, **explore the existing codebase** and summarise what is already built, what is missing, and where it differs from this document.
- **Do not rewrite working code** without asking. Extend it.
- Follow the decisions in this file. If something in the code conflicts with them, point it out and ask before changing it.
- Ask before adding new major dependencies.
---

## 1. Project overview

**Title:** An Intelligent Real-Time Transaction Risk Monitoring and Fraud Detection System (SentinelPay)

**Problem statement:** To design and implement a real-time intelligent fraud detection and risk monitoring system that overcomes the limitations of conventional rule-based fraud detection by providing accurate anomaly detection, explainable decision support, and automated investigation of suspicious financial transactions.

**Users:** Banks. A bank uses the tool to:
1. Detect fraudulent transactions in real time
2. Get an explanation of *why* a transaction is risky
3. Investigate suspicious cases automatically (AI agent)
4. Notify the customer about flagged or blocked transactions

**Core idea:**
- **ML decides** (fast, milliseconds): Isolation Forest + XGBoost score every transaction.
- **SHAP explains** which features drove the score.
- **RAG + LLM agent investigates** only suspicious transactions, adding context (past fraud cases, fraud patterns, bank policies, regulations) and recommending an action.
- **Analyst feedback retrains** the model.

**Key principle:** The LLM is used for *investigation and explanation*, **not for detection**. ML is faster, cheaper and more accurate for scoring.

---

## 2. System architecture (6 layers)

```
1. TRANSACTION INPUT
   ├── Transaction Simulator (React)   → real-time stream
   └── Statement Upload (PDF/CSV/Excel) → BATCH / offline mode
            │
2. INGESTION AND CONTEXT
   ├── Ingestion Service (Node.js/Express, OCR, validation)
   └── Transaction Context Engine (MongoDB = history/profiles, Redis = velocity counters)
            │
3. ML RISK SCORING
   Feature Engineering → Isolation Forest (anomaly_score) → XGBoost (+ anomaly_score) → SHAP
            │
4. RISK ROUTING
   ├── Low risk    → auto-approve, log SHAP reasons
   ├── Medium risk → step-up verification (OTP / "is this you?") + agent investigates
   └── High risk   → hold/block immediately + agent investigates
            │
5. AGENTIC INVESTIGATION (async, only medium/high)
   Investigation Agent (LangGraph + LLM) ⇄ Fraud Knowledge Base (ChromaDB, RAG)
            → Evidence Correlation & Reasoning (risk assessment, confidence, action)
            │
6. DECISION AND RESPONSE
   ├── Policy Validation (deterministic rules + agent recommendation)
   │     → Approved / Flagged / Verified / Blocked
   ├── Customer Alerts (SMS, email, voice)
   └── Operations Console (React): risk monitoring, case investigation, XAI, alerts
            │
   ↻ FEEDBACK LOOP: analyst-confirmed labels from the console → retrain XGBoost
```

**Notes:**
- Statement upload is **batch mode**, not real-time. Label it that way.
- The decision is made by ML first (real-time). The agent investigation runs **asynchronously** afterwards.
- Send a **random 1–2% sample of low-risk transactions** to the agent as an audit, to catch false negatives.

---

## 3. Tech stack

| Layer | Tech |
|---|---|
| Frontend (simulator, ops console) | React, JavaScript |
| Ingestion API | Node.js, Express (+ Python for OCR/parsing) |
| Storage | MongoDB (transaction history, user profiles, cases) |
| Real-time counters | Redis (velocity windows, recent activity) |
| ML | Python, pandas, NumPy, scikit-learn (Isolation Forest), XGBoost, SHAP |
| Agent | LangGraph + LLM |
| Knowledge base / RAG | ChromaDB (embeddings, vector search) |
| Notifications | SMS / email / voice providers |

---

## 4. Final model decision

### Chosen approach: Isolation Forest + XGBoost hybrid

```
Transaction features ──► Isolation Forest ──► anomaly_score
                                                   │
Transaction features + anomaly_score ──────► XGBoost ──► fraud probability ──► SHAP ──► Agent
```

The Isolation Forest score is **an input feature to XGBoost**. The two models are not separate voters.

| Component | Role | Why |
|---|---|---|
| Isolation Forest | Unsupervised anomaly score | Catches new/unseen fraud (zero-day, bots, new channels) |
| XGBoost | Final supervised classifier | Learns known fraud patterns from labels; combines weak signals |
| `scale_pos_weight` | Handles class imbalance | Fraud is about 1% of data |
| SHAP (TreeExplainer) | Per-prediction explanation | Fast, exact; gives the agent its "why" |
| Expected loss = P(fraud) × amount | Alert prioritisation | Idea borrowed from the reference paper |

**One-line justification:** XGBoost protects against fraud we've seen before. Isolation Forest protects against fraud we haven't seen yet. Each covers the other's blind spot.

### Why NOT other options
- **KNN (reference paper's choice):** slow at prediction time (compares against all stored data), poor fit for SHAP, sensitive to scaling, no feature importance.
- **Isolation Forest alone:** unusual ≠ fraud. It raises many false alarms on genuine-but-unusual purchases, misses fraud that mimics normal behaviour, ignores labels, and can't learn from analyst feedback.
- **XGBoost alone:** misses brand-new fraud patterns not in training data.
- **LLM-only detection:** slow, expensive, inconsistent, bad at numerical patterns, doesn't scale.

### How the two correct each other (examples)
| Scenario | XGBoost alone | IF alone | IF + XGBoost |
|---|---|---|---|
| New QR-code collect-request scam | Missed | Caught | Caught |
| Bot card-testing (₹1, 0.8s sessions, 300 tx/IP) | Missed | Caught | Caught |
| Brand-new channel, no fraud history | Guessing | Caught | Caught |
| Fraudsters adapt (daytime, under limits, 3-hop chain) | Fooled | Caught | Caught |
| Genuine ₹1.8L Diwali laptop purchase | Approved | False alarm | Approved |

---

## 5. Implementation rules (ML)

1. Train **Isolation Forest on non-fraud training data only**, so it learns what "normal" looks like.
2. **No data leakage:** fit IF (and any scalers/encoders) on the training split only; compute `anomaly_score` for train/validation/test separately.
3. Prefer a **time-based split** (train on earlier transactions, test on later ones).
4. XGBoost: set `scale_pos_weight ≈ (#non-fraud / #fraud)`.
5. **Don't use a 0.5 threshold.** Tune low/medium/high cut-offs on a validation set for good recall at an acceptable false positive rate. Starting point: low < 0.3, medium 0.3–0.7, high > 0.7.
6. Use `shap.TreeExplainer` on XGBoost; store the **top 3–5 SHAP features per transaction** for the agent and the console.
7. Save models with versioning so retraining from feedback is traceable.

### Metrics (do NOT use accuracy as the main metric)
- Precision, Recall, F1
- **PR-AUC** (main metric for imbalanced data)
- **Recall at 5% FPR** (the standard used by the BAF benchmark)
- ROC-AUC (secondary)

### Results table (models to compare)
| Model | Purpose |
|---|---|
| Rules-only | Traditional bank baseline |
| Logistic Regression | Simple ML baseline |
| KNN | Reference paper's model |
| Isolation Forest only | Unsupervised baseline |
| Autoencoder (optional) | Deep anomaly baseline |
| XGBoost only | Supervised baseline |
| **Isolation Forest + XGBoost** | **Proposed model** |

---

## 6. Features

### Priority 12 (build these first)
1. Amount
2. Amount ÷ user's 30-day average (amount spike)
3. Transactions in last 1 hour (velocity)
4. Total amount in last 24 hours
5. Distance from user's usual location
6. Impossible travel flag (distance ÷ time since last tx)
7. Hour of day / night flag (12 AM–5 AM)
8. New device flag
9. New beneficiary flag
10. Failed attempts (PIN/OTP) in last 1 hour
11. Balance drain ratio (amount ÷ available balance)
12. Merchant category / transaction type

### Full feature groups
**Transaction:** amount, type (UPI/card/NEFT/IMPS/ATM/online), merchant category, merchant risk score, round-amount flag, channel, international flag

**Amount deviation:** amount ÷ user avg, amount z-score (per user), largest-ever flag, balance drain ratio, small "test" transactions before a big one

**Velocity:** tx count in 1 min / 10 min / 1 h / 24 h; amount in 1 h / 24 h; failed attempts; new beneficiaries in 24 h; time since last tx; distinct receivers in short window

**Location:** distance from home/usual location, impossible travel, new country/city, IP vs GPS mismatch, high-risk location, VPN/proxy/TOR

**Temporal:** hour, day of week, weekend, unusual hour *for this user*, account age, time since password/phone/email change

**Device & session:** new device, accounts per device, device/OS change, session duration, SIM changed recently, remote-access app running (AnyDesk/TeamViewer), copy-pasted UPI ID/account number, on a call while transacting

**Behavioural (per-user baseline):** first-time beneficiary, new merchant category for this user, deviation from usual pattern, frequency vs user's normal

**Receiver / mule:** receiver account age, distinct senders to receiver in 24 h, receiver previously reported, pass-through behaviour (money in and out within minutes)

**Graph-style (cheap GNN substitute):** receiver linked to known fraud account, device linked to fraud, senders-per-receiver count

**Model-derived:** `anomaly_score` from Isolation Forest

---

## 7. Handling fraud that looks normal (mimicry / account takeover)

Fraudsters can make *one* transaction look normal, but not the whole context. Score each transaction against:

1. **The user's own baseline,** not the global average (stored in the Context Engine).
2. **The event sequence before it:** password reset → phone/email change → new beneficiary → transfer within 30 min. Features: minutes since credential change, minutes since beneficiary added, profile changes in 24 h.
3. **The receiver's risk:** mule account signals (new account, many senders, pass-through, near-zero balance).
4. **Aggregates (slicing):** many small transactions adding up (1 h / 24 h totals, count to same receiver).
5. **Device/session signals:** remote-access apps, SIM swap, session speed, copy-pasted IDs.
6. **Network links:** known fraud receivers/devices in the knowledge base; the agent can say "this receiver appears in 3 confirmed fraud cases".
7. **Supervised learning + feedback:** XGBoost learns combinations of weak signals once analysts label cases.
8. **Step-up verification for the grey zone:** OTP/biometric, "Are you on a call with someone asking you to pay?", cooling period for first large transfer to a new beneficiary.

---

## 8. Agentic investigation (RAG)

- **Triggered only for medium/high risk** (plus a 1–2% low-risk audit sample).
- **Inputs to agent:** transaction, user context, fraud probability, anomaly score, top SHAP features, expected loss.
- **Agent steps (LangGraph):** plan investigation → select tools → collect evidence → analyse → reason → recommend.
- **Tools:** SHAP explainer, user history lookup (MongoDB), behavioural comparison, RAG search over the knowledge base.
- **Knowledge base (ChromaDB):** past fraud cases, fraud patterns/typologies, bank policies, regulations (e.g. RBI guidelines), known fraud receivers/devices.
- **Output:** risk assessment, confidence, recommended action (approve / verify / block), and a human-readable explanation, e.g. *"Amount 9× usual average, new device, 3 AM, receiver account 2 days old and linked to 3 prior fraud cases."*
- **Policy Validation** combines deterministic rules with the agent's recommendation for the final state: **Approved / Flagged / Verified / Blocked.**

---

## 9. Customer notification

- Notify only on **flagged / verify / blocked** transactions.
- Simple message, e.g. *"Was this you? Reply YES/NO."*
- The customer's reply feeds into the feedback loop as a label.

---

## 10. Transaction simulator: test scenarios to implement

Build these as buttons/presets for the live demo:
1. **Normal transaction** (baseline)
2. **Amount spike** (10× usual)
3. **Impossible travel** (Delhi → London in 20 min)
4. **Account takeover:** password reset → new beneficiary → transfer
5. **Slicing:** 20 × ₹5,000 in an hour
6. **Mule receiver:** new account receiving from many senders
7. **QR-code collect scam:** first-ever collect request, 2-day-old receiver
8. **Bot card testing:** many ₹1 transactions, 0.8 s sessions, same IP
9. **Genuine but unusual:** big festive purchase on known device (should be approved)

The simulator must generate fields the dataset may lack (location, device, session, beneficiary-added time, SIM change, etc.).

---

## 11. Dataset (decided: FraudX_SimS)

**Chosen:** `dataset/FraudX_SimS.csv` (git-ignored, 148 MB). Supervised card-transaction data: 713,995 rows, 1,000 clients, 200 merchants, 3,232 devices, January 2024, 0.29% fraud (`is_fraud`), with 7 labelled fraud scenarios (`scenario_1..7_flag`). Columns include amount, MCC/category/high-risk MCC, client and merchant x/y (0–100 map), channel (POS/Mobile/Web), currency, device_id, hour, day_of_week, geo_distance, is_local, visit_count. `time_since_last_txn` in the file is broken (−1/0); ingestion computes it itself. This is the training data for XGBoost.

Customers and merchants in the database are built from it (`npm run db:reference`, genuine rows only). Amounts keep the dataset's units and are displayed as ₹.

Candidates that were considered:
- **IEEE-CIS Fraud Detection** (rich features, card transactions)
- **PaySim** (mobile money; no location/device, so simulate them)
- **Kaggle Credit Card Fraud** (PCA-anonymised; hard to explain features)
- **BAF (Feedzai Bank Account Fraud)**: account-opening fraud, not transaction fraud

Whichever is chosen, simulate the missing fields needed for the features above.

---

## 12. Reference paper (summary + critique)

**Paper:** Usman et al., *"Financial Fraud Detection Using Value-at-Risk With Machine Learning in Skewed Data"*, IEEE Access, 2024.

**What it does:** Uses the BAF dataset (1M new-bank-account applications, ~1.1% fraud). Converts features to "log returns", applies Value-at-Risk (expected loss + expected shortfall at 99.5%) with an event-tree (4 fraud outcomes) to create "risk-return features", then classifies with Logistic Regression, Naive Bayes and KNN. Reports KNN (k=3) as best: recall 0.95, F1 0.93, plus a custom "Detection Rate" of 0.94.

**Critique (why we didn't follow it):**
1. The final metrics (0.8, 0.8667, 0.9167, 0.75, 0.95) look like clean fractions from a **tiny test set**, not 1M rows.
2. "Log return" compares row i with row i−1, but rows are **different applicants**, not a time series.
3. The raw-feature baseline used **no imbalance handling**, so near-zero recall was expected.
4. The comparison with LightGBM isn't fair: the benchmark reports recall at 5% FPR, a different measure.
5. BAF is **account-opening fraud**, while our project is **real-time transaction fraud**.
6. KNN is unsuitable for real-time scoring and SHAP explanations.

**What we borrowed:** the **expected loss** idea (P(fraud) × amount) for alert prioritisation, and the **event-tree outcomes**, which map onto our Approved/Flagged/Verified/Blocked states.

---

## 13. Alternatives considered (for report / future scope)

| Approach | Verdict |
|---|---|
| Graph Neural Networks | Best for fraud rings. **Future scope.** Use graph-style features now. |
| Sequence models (LSTM/Transformer) | Captures event sequences, but heavy. Hand-built sequence features instead. |
| Autoencoder | Alternative to IF. Include as a baseline. |
| Rules + ML | Traditional. Use rules-only as the baseline we beat. |
| Streaming + online learning (Kafka/Flink, River) | Production scaling. **Future scope.** |
| Federated learning across banks | Privacy-preserving shared learning. **Future scope.** |
| LLM-only detection | Rejected: slow, costly, inaccurate on numbers. |

---

## 14. Viva one-liners

- *"The ML model scores every transaction in milliseconds. Only suspicious ones go to an LLM agent, which uses SHAP and RAG over past fraud cases and policies to explain why they were flagged and recommend an action. Analyst decisions feed back to improve the model."*
- *"XGBoost catches fraud we've seen before. Isolation Forest catches fraud we haven't seen yet."*
- *"Fraudsters can fake one transaction, but not the whole context: user baseline, event sequence and receiver risk."*
- *"We use the LLM for investigation, not detection."*
- *"We chose a hybrid tree model over GNNs and sequence models for the best balance of accuracy, real-time speed and explainability, which banks need for compliance."*

---

## 15. Implementation notes (where the code differs from this document)

- **Storage is PostgreSQL (Prisma), not MongoDB.** Transactions, customers, merchants, staff and audit logs live in Postgres; Redis is the Context Engine (velocity, visits, devices). Kafka (KRaft) connects the services. All three run as local Docker containers.
- **Single bank, staff-only console.** Roles are ADMIN and ANALYST; no self-registration and no demo account. Admin creates staff (`POST /admin/users`).
- **Simulator = bank payment channel.** It calls ingestion with `BANK_CHANNEL_API_KEY` (`x-api-key`). It sends `sim.scenario` / `sim.isFraud` as ground truth, which is used only by the admin evaluation page.
- **Isolation Forest** rebuilt on FraudX_SimS (genuine training rows only, time split: day 1 warm-up, train 2-21, validation 22-26, test 27-31; versioned under `ml-service/models/isolation_forest/`). It reads the features ingestion computes (no separate ML-side profiles), and `src/ml/dataset.py` replays the CSV the same way for training. Its score is stored as `anomalyScore` / `anomalySeverity` on the transaction (only when MEDIUM / HIGH).
- **XGBoost scores live traffic** (v1.0.0 under `ml-service/models/xgboost/`, trained by `scripts/train_xgboost.py`; inputs are the forest features plus `anomaly_score`, out-of-fold for training rows). The ML service publishes one `scores` event per payment; analytics stores `fraudProbability`, `riskLevel`, `expectedLoss` and `riskReasons` (top 5 SHAP reasons). Cut-offs are tuned on validation (2% / 0.5% of genuine payments), not the 0.3 / 0.7 starting point, which would catch almost nothing because probabilities are corrected for `scale_pos_weight`.
- **Risk routing lives in analytics** (`analytics-service/src/services/policy.ts`), applied once when the `scores` event arrives. XGBoost HIGH → BLOCKED, MEDIUM → FLAGGED, LOW → APPROVED; with no XGBoost result, a forest MEDIUM / HIGH → FLAGGED, never BLOCKED. On the transaction: `routing` (first decision, never changes), `decision` (current), `decisionSource` (ROUTING / POLICY / CUSTOMER), `decisionReasons`, `flaggedAt` (first time held; all "flagged" counts use it). Decisions are published on Kafka `decisions`.
- **Impossible-travel rule:** POS payment, ≤ 10 min since the previous one and ≥ 117 map units away → at least FLAGGED. The dataset's map is not real geography (genuine customers often move 100+ units in minutes), so the threshold is calibrated to trip on 0.05% of genuine in-store payments. The simulator preset uses two POS payments at merchants ≥ 125 units apart.
- **Customer alerts** (notification service, from `decisions`): one `CustomerAlert` per held payment ("Was this you? Reply YES or NO."). Customers have no phone/email in the dataset, so alerts are stored as NO_CONTACT and shown in the console, where staff record the reply: YES → VERIFIED, NO → BLOCKED (counts as confirmed fraud). Staff get email/SMS on BLOCKED only when SMTP/Twilio are configured. The notification service no longer reads `anomalies`.
- **Agent = `investigation-service`** (Python, port 8001): LangGraph + ChromaDB (local embedding model, no key) + **Gemini free tier** (`GEMINI_API_KEY`, `gemini-flash-lite-latest`, paced to one call per 6 s and 200 a day). Without a key it writes a rule-based summary (`rules-fallback`). Requests come from analytics on `investigation-requests` (held payments, a 2% audit sample via `INVESTIGATION_AUDIT_RATE`, staff re-investigate); results go back on `investigations` and are stored in the `investigations` table. Typologies are retrieved by weighted signal tags, then vector distance. The knowledge base has no official RBI text yet (`knowledge/regulations/`). `tokenizers` is pinned below 1.0 because Chroma's embedding breaks with 1.0. Details: `investigation-service/README.md`.
- **Policy validation:** the agent can only escalate (confidence ≥ 0.6, real model only): BLOCK turns FLAGGED into BLOCKED and APPROVED into FLAGGED, VERIFY turns APPROVED into FLAGGED. APPROVE never releases a held payment; a customer's reply is final.
- **Analyst labels change the decision:** GENUINE releases a held payment as VERIFIED (not when the customer replied NO), FRAUD blocks it (`decisionSource` ANALYST). After an analyst's FRAUD, a customer YES cannot release it, and the agent cannot change an analyst's decision. Staff are not alerted about an analyst's own block.
- **Retraining from labels** (admin, Models page): the admin service exports labelled live payments (analyst label, else customer reply), the ML service runs `train_xgboost.py --feedback --gate` in the background. Labels join the training rows only (weight 10); validation and test stay the dataset's days, and the new version goes live (hot-loaded) only if test PR-AUC is not lower. Every version keeps its `feedback.json`; any version can be made live again (rollback). Needs the dataset file.
- Statement upload (batch mode) is not built yet.
- **SHAP:** XGBoost computes exact TreeSHAP values itself (`pred_contribs=True`), so the `shap` package is optional (plots only).
- **Analyst labels** (`analystLabel` FRAUD/GENUINE) are stored on each transaction and feed the retraining above.
- Full redesign details: `plan.md`.

# SentinelPay Redesign Plan: Simulator → Database → Admin Analysis

> Status: **approved, in progress**. Branch: `sam`.
> Scope: simulator, ingestion, database, analytics (admin analysis), admin stats, console.
> **Out of scope: the ML service is not modified.**

---

## 1. Goal

A bank admin watches every card/payment transaction in real time and can spot and confirm fraud.

- The simulator behaves like a real bank: real customers spend at real merchants, from their own devices, with occasional fraud.
- Transactions carry the **same attributes as our supervised dataset** (`dataset/FraudX_SimS.csv`), so the XGBoost model trained on it (later phase) can score live traffic directly.
- The existing Isolation Forest anomaly detection stays, but as a **score on each transaction** (not a separate "anomaly" feature). This matches `CLAUDE.md` §4: the IF `anomaly_score` later becomes an input feature to XGBoost.
- Only bank staff use the system. No demo accounts, no no-token shortcuts, no SaaS leftovers.

---

## 2. The dataset we design around

`FraudX_SimS.csv`: 713,995 transactions, 1,000 clients, 200 merchants, 3,232 devices, January 2024, **0.29% fraud** (2,102 rows).

| Column | Meaning | Kind |
|---|---|---|
| `CLIENT_ID` | customer | raw |
| `TX_DATETIME` | time of transaction | raw |
| `AMOUNT` | amount (1 – 517, median 90) | raw |
| `MERCHANT_ID` | merchant (200) | raw |
| `MCC`, `Category` | merchant category code (10 categories) | raw (from merchant) |
| `HighRiskMCC` | MCC is 5944 Jewelry, 6051 Digital Wallets or 7995 Gambling | derived from MCC |
| `x_client`, `y_client` | customer home on a 0–100 map (fixed per customer) | raw (from customer) |
| `x_merchant`, `y_merchant` | merchant location (fixed per merchant) | raw (from merchant) |
| `channel` | POS (97%), Mobile, Web | raw |
| `currency` | USD; EUR/GBP only on non-POS | raw |
| `device_id` | device used (about 5 per customer) | raw |
| `hour`, `day_of_week`, `is_weekend` | time features | derived |
| `geo_distance` | distance customer home → merchant | derived |
| `is_local` | `geo_distance < 30` | derived |
| `visit_count` | repeat visits (0–6) | derived |
| `time_since_last_txn` | gap since previous transaction | derived |
| `is_fraud` | label | label |
| `scenario_1..7_flag` | which fraud type | label |

### Fraud types (from profiling the flagged rows)

| Flag | Rows | What it looks like |
|---|---|---|
| S1 | 57 | Night (~4 AM), away from home, ~1.7× usual amount |
| S2 | 19 | Very far merchant (distance ~98) |
| S3 | 51 | Repeated visits in quick succession, away from home |
| S4 | 72 | Night-time (0–5 AM) |
| S5 | 138 | High amount (~1.8×) at a high-risk MCC |
| S6 | 90 | New device, burst of small payments ~1 min apart (bot / card testing) |
| S7 | 1,717 | Compromised card: normal amounts, but at non-local merchants |

**Decision: the system uses the dataset's own units** (amount scale, 0–100 map, its 200 merchants, its MCCs, POS/Mobile/Web), so models trained on the dataset work on live data with no conversion layer.

---

## 3. Target architecture

```
┌────────────────────┐  POST /v1/transactions   ┌──────────────────────────────────┐
│ Simulator (React)  │ ───────────────────────► │ Ingestion :3000                  │
│ customers+merchants│   x-api-key (bank key)   │ validate → Context Engine (Redis)│
│ normal traffic     │                          │ → derive features → Postgres     │
│ S1–S7 + scenarios  │ ◄─ GET /v1/reference ─── │ → Kafka "transactions"           │
└────────────────────┘                          └──────────────┬───────────────────┘
                                                               │ (same message format as today)
                                        ┌──────────────────────┴───────┐
                                        ▼                              ▼
                         ┌─────────────────────────┐      ┌──────────────────────────┐
                         │ ML service :8000        │      │ Analytics :3003          │
                         │ (UNCHANGED, IF model)   │      │ SSE "transaction.new"    │
                         │ → Kafka "anomalies"     │ ───► │ attach anomaly score to  │
                         └─────────────────────────┘      │ the transaction, SSE     │
                                                          │ "transaction.scored"     │
                                                          └────────────┬─────────────┘
                                                                       ▼
                                                     ┌──────────────────────────────────┐
                                                     │ Console (React) — staff login    │
                                                     │ Dashboard · Transactions (live)  │
                                                     │ Transaction detail · Customers   │
                                                     │ Evaluation · Admin users/models  │
                                                     └──────────────────────────────────┘
```

Unchanged: Kafka/Redis/Postgres Docker containers, single `backend/.env`, admin-service auth (`/auth`), ADMIN/ANALYST roles.

---

## 4. Database (Prisma)

### New tables

**Customer** (1,000 rows, built from the dataset)
| Field | Notes |
|---|---|
| `id` | `C0000` … `C0999` (from `CLIENT_ID`) |
| `homeX`, `homeY` | from `x_client`, `y_client` |
| `knownDevices` | string[]: devices seen in the customer's genuine transactions |
| `usualMerchants` | int[]: the customer's most frequent merchants |
| `avgAmount`, `stdAmount` | from genuine transactions |
| `txPerDay` | typical activity level |
| `createdAt` | |

**Merchant** (200 rows, built from the dataset)
| Field | Notes |
|---|---|
| `id` | `MERCHANT_ID` |
| `name` | generated display name, e.g. `Merchant 030 · Digital Wallets` |
| `mcc`, `category`, `highRiskMcc` | |
| `x`, `y` | from `x_merchant`, `y_merchant` |

**Transaction** (replaces the current table)
| Group | Fields |
|---|---|
| Identity | `id`, `txId` (unique), `customerId` → Customer, `merchantId` → Merchant, `timestamp`, `ingestedAt` |
| Raw (dataset) | `amount`, `currency`, `channel`, `deviceId`, `mcc`, `category`, `highRiskMcc`, `customerX`, `customerY`, `merchantX`, `merchantY` |
| Derived (dataset) | `hour`, `dayOfWeek`, `isWeekend`, `geoDistance`, `isLocal`, `visitCount`, `timeSinceLastTxnMin` |
| Derived (`CLAUDE.md` §6 priority features) | `isNewDevice`, `isNight`, `txCount1h`, `amount24h`, `amountToAvgRatio` |
| Anomaly (from ML, filled asynchronously) | `anomalyScore`, `anomalySeverity`, `anomalyFlags` (string[]), `anomalyExplanation`, `scoredAt` |
| Reserved for XGBoost (later phase, nullable) | `fraudProbability`, `riskLevel` |
| Analyst feedback (`CLAUDE.md` feedback loop) | `analystLabel` (FRAUD / GENUINE / null), `labeledBy`, `labeledAt`, `labelNote` |
| Simulator ground truth (hidden from list view) | `simScenario` (NORMAL, S1–S7, …), `simIsFraud` |

The ground-truth fields let us measure detection quality on live traffic (precision/recall, `CLAUDE.md` §5 metrics). A real bank would not have them; they exist only because the data is simulated.

### Kept
`User` (staff), `NotificationSettings`, `NotificationLog`, `ModelArtifact`, `AuditLog`.

### Removed
`Anomaly`, `InvestigationCase`, `AgentInvestigation`, `FraudKnowledgeDoc`, `DecisionPolicy` (fake seeded agent data; the real agent is a later phase), `UserBehaviorProfile`, `BatchJob`, `BatchError` (CSV upload), `ApiKey`, `Report`, and the staff `userId` / `endUserId` on transactions.

### Reference data
A one-time script (`packages/database/scripts/build-reference.ts`) reads the 148 MB CSV and writes small files, `prisma/reference/customers.json` and `merchants.json`, which are committed.
- `db:seed` loads these, so teammates do not need the CSV to run the project.
- `dataset/` is added to `.gitignore`: the CSV is larger than GitHub's 100 MB file limit.

---

## 5. Services

### Ingestion (:3000)
- `POST /v1/transactions`: auth by `x-api-key` = `BANK_CHANNEL_API_KEY` from `.env` (the "core banking system" channel). **No token-less bypass, no demo user.**
- Request (raw fields only; the server derives the rest):
  ```json
  { "txId": "...", "customerId": "C0042", "merchantId": 30, "amount": 143.44,
    "currency": "USD", "channel": "POS", "deviceId": "dev_81",
    "timestamp": "2026-12-19T14:57:18Z",
    "sim": { "scenario": "NORMAL", "isFraud": false } }
  ```
- **Context Engine (Redis)**, per customer:
  - last transaction time and location
  - devices seen
  - 1-hour transaction list and 24-hour amount total
  - visits per merchant
- Derives every field in §4, saves the transaction, and publishes to Kafka `transactions` **in the current message format** (`meta.end_user_id` = customer id, `meta.user_id` = `"bank"`, `data.merchant` = merchant name, `data.category`, `data.location` = `"x,y"`). The ML service keeps working unchanged.
- `GET /v1/reference`: customers and merchants for the simulator (same API key).
- Removed: CSV batch upload (BullMQ), per-user API keys, the dev bypass.

### Analytics (:3003), the admin analysis API (staff JWT)
- **Kafka consumers:**
  - `transactions` → SSE `transaction.new`
  - `anomalies` (ML output) → update that transaction's anomaly fields → SSE `transaction.scored`
- **Endpoints:**
  - `GET /transactions`: filters for customer, channel, category, severity, flagged-only, label, date range and search; paginated
  - `GET /transactions/:id`: full detail, derived features, anomaly result, and the customer's recent transactions
  - `PATCH /transactions/:id/label`: mark FRAUD / GENUINE with a note (feedback loop)
  - `GET /customers` and `GET /customers/:id`: profile, devices, spending, history
  - `GET /stats/overview`: counts, volume, flagged count/rate, labelled count
  - `GET /stats/timeseries`: transactions vs flagged over time
  - `GET /stats/breakdown`: by channel, category and severity
  - `GET /evaluation` (ADMIN): confusion matrix, precision, recall and F1 of the anomaly flag vs simulator ground truth, with per-scenario recall
  - `GET /events`: SSE live stream
- Removed: anomaly, investigation, knowledge-base, policy and report endpoints.

### Admin-service (:3005)
- `/admin/stats` and `/admin/stats/charts` switch from anomalies to transactions.
- Auth, users and models unchanged.

### Notification (:3001)
- Unchanged. ML still publishes anomalies, but `meta.user_id` is `"bank"` (no staff account), so it sends nothing.
- Customer alerts (`CLAUDE.md` §9) come in the risk-routing phase.

### ML (:8000)
- **Not modified.** It keeps scoring each transaction with Isolation Forest and publishing to `anomalies`.

---

## 6. Simulator (rewrite)

**Startup:** a connection panel takes the ingestion URL and the bank channel key, then loads customers and merchants from `GET /v1/reference`.

**Normal traffic** (realistic, per customer):
- customer picked weighted by their activity level
- merchant from the customer's usual merchants (occasionally a new nearby one)
- device from the customer's known devices
- amount ≈ lognormal around the customer's own average
- channel POS 97% / Mobile / Web; currency USD on POS, else USD/EUR/GBP (dataset mix)
- timestamp = now

**Fraud buttons** (each sends a labelled transaction or sequence):

| Button | Source | What it sends |
|---|---|---|
| S1 Night spree away from home | dataset | 4 AM, non-local merchant, ~1.7× amount |
| S2 Far-away merchant | dataset | merchant at distance > 90 |
| S3 Repeat hits | dataset | same non-local merchant, several times in a few minutes |
| S4 Night transaction | dataset | 0–5 AM, otherwise normal |
| S5 High-risk splurge | dataset | ~1.8× amount at Jewelry / Wallets / Gambling |
| S6 Bot card testing | dataset + `CLAUDE.md` #8 | new device, 10–20 small payments ~1 min apart |
| S7 Compromised card | dataset | normal amounts at non-local merchants |
| Amount spike (10×) | `CLAUDE.md` #2 | 10× the customer's average |
| Impossible travel | `CLAUDE.md` #3 | two payments far apart on the map, minutes apart |
| Slicing | `CLAUDE.md` #5 | 20 medium payments within an hour |
| Genuine but unusual | `CLAUDE.md` #9 | big purchase on a known device at a usual merchant (should not be flagged) |

`CLAUDE.md` scenarios that need fields the dataset lacks (account takeover, mule receiver, QR collect scam: beneficiary, password reset, SIM swap) are **future work**, added when those fields are added.

**Controls:** start/stop, rate (transactions per second), fraud mix %, a live log (scenario tag, status), and sent/failed counters.

---

## 7. Console (frontend)

| Page | Content |
|---|---|
| Login | staff login only (no quick-login demo buttons) |
| Dashboard | KPIs (transactions, volume, flagged, flag rate, labelled), live chart, breakdown by channel/category/severity |
| Transactions | live table (new rows stream in), flagged rows highlighted, filters, search |
| Transaction detail | raw fields, derived features as risk-signal chips (new device, night, far from home, high-risk MCC, burst, 3× amount), anomaly score/flags/explanation, customer's recent history, **Mark Fraud / Mark Genuine** |
| Customers | list and profile (home, devices, usual merchants, spending, history) |
| Evaluation (admin) | detection quality vs simulator ground truth |
| Admin: Users, Models | kept |
| Settings | kept (profile, password) |

**Removed pages:** Anomalies, Investigations, Knowledge Base, Analysis, Upload, Live Feed (merged into Transactions), Admin Playground, Landing page (`/` goes to login).

---

## 8. Implementation steps

Each step ends with a check before the next one starts.

| # | Step | Check |
|---|---|---|
| 0 | Backup: `pg_dump`, `.env`; work on `sam` | backup files exist |
| 1 | Reference builder script → `customers.json`, `merchants.json`; `.gitignore` the dataset | 1,000 customers / 200 merchants; values match the CSV |
| 2 | Prisma schema + seed (admin + reference data), reset DB | `prisma validate`, `db push`, seed counts |
| 3 | Ingestion: validator, API key auth, Context Engine, derivation, producer, reference endpoint; remove batch/API keys/bypass | `tsc`; curl a transaction; derived fields correct; no key → 401 |
| 4 | Analytics: consumers, endpoints, SSE, evaluation; remove old routes | `tsc`; ML-scored transaction gets anomaly fields; SSE receives both events |
| 5 | Admin-service stats on transactions | `tsc`; jest; `/admin/stats` |
| 6 | Simulator rewrite | build; normal traffic + every scenario button reaches the DB with the right `simScenario` |
| 7 | Console pages; remove old pages | `vite build`; manual walk-through |
| 8 | Cleanup: dead code, README, `CLAUDE.md` update (Postgres, single `.env`, this design) | grep for removed names; full end-to-end run; evaluation page shows numbers |

---

## 9. Known limits and risks

- **ML retrainer and Isolation Forest quality:** resolved on 2026-12-20. The Isolation Forest was rebuilt on the dataset with ingestion's features, and the automatic retrainer and ML-side Redis profiles were removed. See `backend/services/ml-service/README.md`.
- **Data reset:** the current transactions, anomalies and seeded investigation cases are deleted (backup first).

## 10. Decisions (answered 2026-12-19)

1. `/auth/register` is **removed**. Only an admin creates staff accounts (new `POST /admin/users` + "Add staff" in the console). Google sign-in only works for accounts that already exist.
2. Amounts are **displayed in rupees (₹)** at the dataset's scale. The dataset's currency code (USD/EUR/GBP) is still stored as a raw attribute (`currency`), shown only in transaction detail.

## 11. Next phases (after this redesign)

1. Train IF + XGBoost + SHAP on the dataset (time-based split, `scale_pos_weight`, PR-AUC, recall at 5% FPR). **Done.**
2. Fill `fraudProbability` / `riskLevel` in the ML service. **Done.**
3. Risk routing (low/medium/high) and customer alerts. **Done** (analytics `policy.ts`, notification `decisions` consumer).
4. Agentic investigation (LangGraph + ChromaDB). **Done** (`investigation-service`, Gemini free tier).
5. Retraining from analyst labels. **Done** (admin Models page, `train_xgboost.py --feedback --gate`).

Steps 1 to 4 changed the notification and ML notes above: notification now reads `decisions`, not `anomalies`. See `CLAUDE.md` section 15.

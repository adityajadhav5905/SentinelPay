# SentinelPay: An Intelligent Real-Time Transaction Risk Monitoring & Fraud Detection Platform

**Department of Electronics & Telecommunication Engineering (E&TCE)**  
**Pune Institute of Computer Technology (PICT), Pune - 43**  
Academic Year: 2026-27 | Group No. 85

---

## 📌 Project Overview
**SentinelPay** is an AI-powered fraud detection and investigation platform that combines Machine Learning anomaly detection, Explainable AI (SHAP), Retrieval-Augmented Generation (RAG via ChromaDB), and autonomous LangGraph-based agentic reasoning.

Instead of making decisions based solely on raw model probabilities or brittle static rules, SentinelPay conducts multi-step autonomous investigations, correlates evidence against regulatory policies (RBI / PCI-DSS) and historical case precedents, and applies deterministic governance to decide whether transactions are **Approved**, **Flagged**, **Verified (Step-Up 2FA)**, or **Blocked**.

---

## 🏛️ System Architecture

```mermaid
graph TD
    subgraph Transaction Input
        A1[Transaction Simulator] 
        A2[Bank Statement Upload PDF/CSV/Excel]
    end

    subgraph Data Ingestion & Normalization
        B[Transaction Ingestion Service + OCR Parser]
    end

    subgraph Machine Learning Layer
        C1[Transaction Context Engine]
        C2[Feature Engineering Temporal/Velocity]
        C3[Fraud Risk Model Isolation Forest]
    end

    subgraph Fraud Knowledge Base RAG
        D1[ChromaDB Vector Store]
        D2[Regulations & Precedent Cases]
    end

    subgraph Agentic Investigation Core
        E1[LangGraph Investigation Agent]
        E2[SHAP Explainability & Evidence Analysis]
        E3[Evidence Correlation & Reasoning]
    end

    subgraph Decision Governance & Response
        F1[Deterministic Policy Rules]
        F2[Response Orchestration: Dashboard, SMS, Email, Voice]
    end

    subgraph Operations Console
        G[SentinelPay Operations Console React]
    end

    A1 --> B
    A2 --> B
    B --> C1
    C1 --> C2 --> C3
    C3 --> E1
    D1 & D2 --> E2
    E1 --> E2 --> E3
    E3 --> F1 --> F2
    F2 --> G
```

---

## 🚀 Key Modules & Capabilities

1. **Multi-Modal Data Ingestion**:
   - Real-time API streaming and Kafka event bus (Apache Kafka, KRaft mode).
   - Batch ingestion (`.csv`, `.xlsx`).
   - Bank Statement parsing with OCR extraction support for scanned PDFs.

2. **Machine Learning & SHAP Explainability**:
   - Feature engineering for velocity, geographic jumps, and temporal bursts.
   - Isolation Forest anomaly detection and risk scoring.
   - Mathematically backed SHAP feature attribution (e.g. `+0.38` velocity spike, `+0.29` geo-teleportation).

3. **RAG Knowledge Base (ChromaDB)**:
   - Vector indexing of RBI Circulars, PCI-DSS compliance requirements, and historical fraud case precedents.
   - Dynamic vector lookup and contextual prompt injection for investigative agents.

4. **Agentic Fraud Investigation Core (LangGraph)**:
   - Dynamic 5-step investigation plans (Entity Resolution, Velocity Audit, Geospatial Trajectory, Regulatory Citation, Risk Correlation).
   - Autonomous tool selection and evidence synthesis.

5. **Decision Governance & Response Orchestration**:
   - Policy guardrails validating agent recommendations before execution.
   - Action states: `APPROVED`, `FLAGGED`, `VERIFIED`, `BLOCKED`.
   - Multi-channel notification pipeline (Dashboard Live Feed, Email, SMS, Voice).

6. **Operations Console**:
   - Real-time incident triage and investigation workbench.
   - Interactive SHAP waterfall breakdown.
   - Knowledge Base explorer and semantic vector lookup simulation.

---

## 🔑 Login Credentials

| Account | Email | Password | Role |
|---|---|---|---|
| **Admin Operations** | `admin@sentinelpay.io` | `Admin@123456` | `ADMIN` |

There is no self-registration and no demo account. The admin creates analyst/admin accounts from **Admin → Staff → Add staff**. Google sign-in works only for an email that already has a staff account.

The simulator is not a staff user: it talks to the ingestion service as the bank's payment channel, using the `BANK_CHANNEL_API_KEY` header (`x-api-key`).

---

## 🛠️ Quick Start Guide

**Prerequisites:** Node.js 20+, Python 3.11+, and Docker Desktop (used only for the local Kafka (KRaft mode), Redis and PostgreSQL containers in `backend/docker-compose.yml`; the app services run directly on your machine).

```powershell
npm install                                   # root (concurrently)
cd backend; npm install; cd ..                # all Node services (npm workspaces)
cd frontend; npm install; cd ..
cd simulator; npm install; cd ..
py -m pip install -e backend\services\ml-service             # Python packages of the ML service
py -m pip install -e backend\services\investigation-service  # and of the investigation agent

copy backend\.env.example backend\.env        # ONE settings file for all services (first time only)
                                              # set BANK_CHANNEL_API_KEY to a long random string
copy simulator\.env.example simulator\.env    # put the SAME key in VITE_BANK_CHANNEL_API_KEY
npm run setup                                 # start containers (Kafka, Redis, Postgres) + create tables
npm run db:seed                               # admin account + 1,000 customers + 200 merchants (required)
npm run dev                                   # start all services (Ctrl+C to stop)
npm run infra:stop                            # stop the containers
```

- **Operations Console**: [http://localhost:5173](http://localhost:5173)
- **Transaction Simulator**: [http://localhost:5174](http://localhost:5174)
- **ML Service Docs**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **Investigation Service Docs**: [http://localhost:8001/docs](http://localhost:8001/docs) (add a free `GEMINI_API_KEY` from aistudio.google.com/apikey to `backend/.env` for model-written investigations)
- **Kafka UI**: [http://localhost:8080](http://localhost:8080)

Reference data: `backend/packages/database/prisma/reference/*.json` is committed, so the 148 MB dataset is **not** needed to run the project. To rebuild it, put `FraudX_SimS.csv` in `dataset/` (git-ignored) and run `npm run db:reference`.

The trained Isolation Forest is committed too (`backend/services/ml-service/models/`). To train a new version, put the dataset in `dataset/` and run `npm run ml:train`, then restart the ML service.

---

## ✅ What is built today

| Area | Status |
|---|---|
| Dataset | `FraudX_SimS` (supervised, 714k rows, 1,000 clients, 200 merchants, 0.29% fraud). Customers and merchants in the DB come from it. |
| Simulator (`simulator/`) | Bank payment channel. Normal traffic follows each customer's real habits (usual merchants, known devices, amount distribution). Fraud presets: dataset scenarios S1–S7 plus amount spike, impossible travel, slicing, and a genuine-but-unusual purchase. |
| Ingestion | `POST /v1/transactions` (bank key). Derives the dataset's features plus the CLAUDE.md priority features (velocity 1 h, amount 24 h, amount ÷ average, new device, night, distance from last transaction) using a Redis context engine, stores the row in Postgres, and publishes it to Kafka. |
| ML | Isolation Forest v2.0.0 trained on the dataset (genuine rows only, time split, versioned). Test days: PR-AUC 0.095, recall at 5% FPR 0.68, against 0.004 / 0.09 for the rules-only baseline. Velocity features are one-sided, and values outside the genuine range are HIGH. Live scoring uses ingestion's features; flagged payments carry their unusual values as the explanation. XGBoost v1.0.0 takes the forest's anomaly score as an extra input and scores every payment live: fraud probability, risk level (LOW / MEDIUM / HIGH), expected loss and the top 5 SHAP reasons. Test days: PR-AUC 0.176, recall at 5% FPR 0.90 (XGBoost alone 0.148, Logistic Regression 0.108, KNN 0.049). See `backend/services/ml-service/README.md`. |
| Risk routing | Analytics routes every scored payment: XGBoost HIGH → BLOCKED, MEDIUM → FLAGGED, LOW → APPROVED; forest-only flag → FLAGGED (never BLOCKED). Impossible-travel rule (two in-store payments ≥ 117 map units apart within 10 minutes) raises a payment to at least FLAGGED. Decisions go to Kafka `decisions`; held payments and a 2% audit sample of approved ones go to `investigation-requests`. |
| Customer alerts | Notification service writes one "Was this you? Reply YES or NO." alert per held payment (status NO_CONTACT, because customers have no phone on file) and emails/SMSes staff on BLOCKED when SMTP/Twilio are configured. Staff record the customer's reply in the console: YES → VERIFIED, NO → BLOCKED. |
| Investigation agent | `investigation-service` (port 8001): LangGraph agent with four tools (model scores and SHAP, customer baseline, links to confirmed fraud, RAG over a ChromaDB knowledge base of typologies, bank policy and confirmed cases). Gemini free tier writes the answer; without a key a rule-based summary is used. The result can only escalate a decision (policy validation in analytics). See `backend/services/investigation-service/README.md`. |
| Console | Dashboard with current decisions, live transactions (SSE) with a Decision filter, transaction detail with the decision and its reasons, customer alerts and YES/NO reply, the agent's investigation (re-run on demand), fraud signals, the XGBoost probability and its SHAP reasons, and an analyst FRAUD/GENUINE label, customers, an admin Models page (both models, every baseline, agent status) and admin evaluation of the forest, XGBoost and risk routing against the simulator's ground truth. |
| Feedback loop | Analyst labels change the decision (GENUINE releases a held payment, FRAUD blocks it) and are training data. An admin retrains XGBoost from the Models page with every labelled payment; the new version goes live only if it is not worse on the held-out test days, and any version can be made live again (rollback). |
| Not built yet | Statement upload (batch mode), official RBI text in the knowledge base (`knowledge/regulations/`), real SMS/voice delivery to customers. |

Amounts are stored in the dataset's units and **displayed as ₹**.

---

## 📚 Project References

1. Z. Liu, J. Gao, H. Yu, and X. Luo, *"A Robust Graph Fraud Detection Model Based on Adversarial Reweighting"*, 2025.
2. H. M. R. Al Lawati, et al., *"An Integrated Preprocessing and Drift Detection Approach With Adaptive Windowing for Fraud Detection in Payment Systems"*, 2025.
3. F. T. Liu, K. M. Ting, and Z.-H. Zhou, *"Isolation Forest"*, ICDM.

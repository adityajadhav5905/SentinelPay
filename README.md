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
- **Kafka UI**: [http://localhost:8080](http://localhost:8080)

Reference data: `backend/packages/database/prisma/reference/*.json` is committed, so the 148 MB dataset is **not** needed to run the project. To rebuild it, put `FraudX_SimS.csv` in `dataset/` (git-ignored) and run `npm run db:reference`.

---

## ✅ What is built today

| Area | Status |
|---|---|
| Dataset | `FraudX_SimS` (supervised, 714k rows, 1,000 clients, 200 merchants, 0.29% fraud). Customers and merchants in the DB come from it. |
| Simulator (`simulator/`) | Bank payment channel. Normal traffic follows each customer's real habits (usual merchants, known devices, amount distribution). Fraud presets: dataset scenarios S1–S7 plus amount spike, impossible travel, slicing, and a genuine-but-unusual purchase. |
| Ingestion | `POST /v1/transactions` (bank key). Derives the dataset's features plus the CLAUDE.md priority features (velocity 1 h, amount 24 h, amount ÷ average, new device, night, distance from last transaction) using a Redis context engine, stores the row in Postgres, and publishes it to Kafka. |
| ML | Isolation Forest anomaly score (ML service unchanged). XGBoost + SHAP: **not built yet**; the `fraudProbability` / `riskLevel` columns are reserved for it. |
| Console | Dashboard, live transactions (SSE), transaction detail with fraud signals and an analyst FRAUD/GENUINE label, customers, and admin evaluation against the simulator's ground truth. |
| Not built yet | XGBoost, SHAP, risk routing, LangGraph agent, ChromaDB, statement upload (batch mode), customer YES/NO replies. |

Amounts are stored in the dataset's units and **displayed as ₹**.

---

## 📚 Project References

1. Z. Liu, J. Gao, H. Yu, and X. Luo, *"A Robust Graph Fraud Detection Model Based on Adversarial Reweighting"*, 2025.
2. H. M. R. Al Lawati, et al., *"An Integrated Preprocessing and Drift Detection Approach With Adaptive Windowing for Fraud Detection in Payment Systems"*, 2025.
3. F. T. Liu, K. M. Ting, and Z.-H. Zhou, *"Isolation Forest"*, ICDM.

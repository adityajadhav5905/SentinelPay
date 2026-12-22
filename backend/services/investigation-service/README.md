# Investigation service (`investigation-service`)

The agentic investigation layer (CLAUDE.md section 8). It investigates payments that risk routing held, plus a random audit sample of approved ones, and recommends an action. It never decides on its own: analytics validates the recommendation against policy.

```
analytics ──► Kafka "investigation-requests" ──► investigation-service ──► Kafka "investigations" ──► analytics
  (held payments, 2% audit sample,                 LangGraph agent                (assessment, confidence,     (stores it, policy
   staff "re-investigate")                         Postgres (read-only)            action, summary, evidence,   validation, console)
                                                   ChromaDB knowledge base         sources, steps)
                                                   Gemini (optional)
```

- **Python 3.11+**, FastAPI, LangGraph, ChromaDB, google-genai, psycopg, confluent-kafka.
- **Port 8001.** Started by `npm run dev` / `npm run dev:backend` (or `npm run dev:investigation`) from the repo root.
- Reads the shared `backend/.env` (`DATABASE_URL`, `KAFKA_BOOTSTRAP_SERVERS`, `GEMINI_API_KEY`).

## The agent

`src/agent.py` builds a LangGraph graph:

```
plan → collect → analyse → reason ─┬─► recommend → END
                                   ├─► follow_up → reason   (model asked for one more search)
                                   └─► fallback → recommend (no model, or it failed)
```

| Step | What it does |
|---|---|
| plan | Loads the payment and lists the tools to run. |
| collect | Runs the four tools (below). Each returns a finding, risk and genuine points, and short highlights. |
| analyse | Adds up the evidence. |
| reason | Sends the evidence and the retrieved passages to Gemini, which answers in a fixed JSON schema (`AgentAnswer`: assessment, confidence, action, summary, key evidence, cited sources, optional follow-up query). |
| follow_up | One extra knowledge search when the model asks for it (at most `AGENT_MAX_LLM_CALLS` = 2 model calls per payment). |
| fallback | Without a key, over the daily limit, or on any model error, a rule-based summary is written from the highlights. Its model is `rules-fallback`. |
| recommend | Drops any source id the model was never shown, then publishes the result. |

### Tools (`src/tools.py`)

| Tool | Evidence |
|---|---|
| `model_scores` | XGBoost probability, risk level, expected loss and the top SHAP reasons; the forest's anomaly score. |
| `customer_baseline` | Compares the payment with the customer's payments older than 24 hours (amount z-score, device, merchant, online channel, currency, night). The last 24 hours are reported separately, so a burst of fraud cannot become its own baseline. |
| `fraud_links` | Confirmed fraud sharing the device, the merchant or the customer, and how many other customers use the device. "Confirmed" means an analyst labelled it FRAUD or the customer replied NO. |
| `knowledge_search` | RAG over the knowledge base (next section). |

## Knowledge base (RAG)

ChromaDB on disk at `data/chroma/` (git-ignored), with Chroma's built-in local embedding model (all-MiniLM-L6-v2, downloaded once, about 80 MB). No API key needed.

| Content | Source | Indexing |
|---|---|---|
| Fraud typologies | `knowledge/typologies/*.md`: dataset scenarios S1 to S7 (profiles measured on FraudX_SimS), plus amount spike, impossible travel, slicing, online foreign-currency payments and genuine-but-unusual purchases | One passage per file. Front matter lists the payment signals the pattern involves. |
| Bank policy | `knowledge/policy/fraud-operations-policy.md` (written for this project, not a real bank's policy) | One passage per `## ` section. |
| Regulations | `knowledge/regulations/` | Empty until official RBI text is added; see the README in that folder. |
| Confirmed fraud cases | Postgres | One passage per case, re-synced every `CASES_REFRESH_S` (300 s), so the base grows as staff confirm cases. |

Typologies use hybrid retrieval: the payment is turned into signal tags (`payment_signals`), typologies that share tags are ranked by the weighted overlap (`SIGNAL_WEIGHT`: impossible travel counts most), then by vector distance. Policy, regulations and similar confirmed cases come from vector search. Documents are re-indexed only when a file changes.

To add knowledge, drop a Markdown file with front matter (`id`, `title`, `kind`, and `signals` for a typology) into `knowledge/` and restart the service.

## Gemini (free tier)

Set `GEMINI_API_KEY` in `backend/.env` (free key from aistudio.google.com/apikey). Without it the service still runs and every investigation uses the rule-based fallback.

| Setting | Default | Meaning |
|---|---|---|
| `GEMINI_MODEL` | `gemini-flash-lite-latest` | Model alias |
| `GEMINI_MIN_INTERVAL_S` | 6 | At most one call every 6 s (free-tier rate limit) |
| `GEMINI_DAILY_LIMIT` | 200 | Calls per day; after that, the fallback is used |
| `GEMINI_TIMEOUT_S` | 45 | Per call |

A 429 from Gemini pauses calls for 60 s.

## Queue

Requests are queued by priority: BLOCKED first, then FLAGGED and staff requests, then audit samples; ties go to the larger expected loss. Duplicate requests are dropped, and an automatic request runs once per process. On start-up, payments from the last day that were requested but have no result are queued again.

## How analytics uses the result

Policy validation (`analytics-service/src/services/policy.ts`, `applyAgentRecommendation`):

- The agent can only **escalate**, and only with confidence ≥ 0.6 from a real model (not `rules-fallback`).
- BLOCK: FLAGGED → BLOCKED, APPROVED → FLAGGED. VERIFY: APPROVED → FLAGGED.
- APPROVE never releases a held payment, and a decision made by the customer is final.

## API

| Method | Path | |
|---|---|---|
| GET | `/v1/health` | Knowledge base ready, Kafka connected, model configured |
| GET | `/v1/status` | Queue, calls today, completed by model, knowledge base size (shown on the admin Models page) |
| GET | `/v1/knowledge/search?q=&k=` | Try the knowledge base |
| POST | `/v1/investigate/{tx_id}?publish=false` | Investigate one payment now; with `publish=true` the result also goes to analytics |

## Tests

```
cd backend/services/investigation-service
py -m pytest -q
```

The tests use fake tools and a fake model, so they need no database, Kafka or key.

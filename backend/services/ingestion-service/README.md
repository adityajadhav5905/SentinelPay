# Ingestion Service (`ingestion-service`, port 3000)

The bank's payment channel sends every card/UPI/web payment here. The service checks the payment, works out its fraud features, saves it and publishes it to Kafka for scoring.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/v1/transactions` | `x-api-key: <BANK_CHANNEL_API_KEY>` | Ingest one payment. Returns `202` with the derived features. |
| `GET` | `/v1/reference` | same key | Customers and merchants (the simulator uses this). |
| `GET` | `/health` | none | Health check. |
| `GET` | `/docs` | none | Swagger UI. |

Errors: `401` wrong/missing key, `400` invalid body, `409` duplicate `txId`, `422` unknown customer or merchant.

### Request body

```json
{
  "txId": "TX-…",
  "customerId": "C0042",
  "merchantId": 30,
  "amount": 54.2,
  "currency": "USD",
  "channel": "POS",
  "deviceId": "D01234",
  "timestamp": "2026-12-19T10:15:00Z",
  "sim": { "scenario": "NORMAL", "isFraud": false }
}
```

`timestamp` is optional (defaults to now). `sim` is the simulator's ground truth: it is stored for the admin evaluation page and is never used for detection.

## What it derives

- **From the dataset's schema:** hour and day of week (in `BANK_TIMEZONE`), weekend, distance customer → merchant (`geoDistance`), `isLocal` (< 30), visit count to this merchant, MCC / category / high-risk MCC.
- **From CLAUDE.md §6:** transactions in the last hour, amount in the last 24 h, amount ÷ customer average, new device, night flag (00–06), minutes and distance since the previous transaction.

Velocity, visits and devices come from the Redis **Context Engine** (`ctx:{customerId}:tx` sorted set, `ctx:{customerId}:dev` hash; entries older than 25 h are trimmed). Customer baselines (home location, known devices, average amount) come from the `customers` table, built from genuine dataset rows.

## Pipeline

```
simulator ──x-api-key──► ingestion ──► Postgres (transactions)
                             │
                             └──► Kafka "transactions" ──► ML service (Isolation Forest)
                                                     └──► analytics service (live console)
```

## Run

Settings come from the single `backend/.env`. From the repo root: `npm run dev:ingestion`. Tests: `npm test` in this folder.

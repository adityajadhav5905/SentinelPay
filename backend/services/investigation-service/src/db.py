"""
Read-only Postgres queries for the agent's tools.

The tables are owned by the Node services (Prisma schema in backend/packages/database);
this service only reads them. Column names are Prisma's camelCase, so they are quoted.

"Confirmed fraud" = an analyst labelled the payment FRAUD, or the customer replied NO
to the "Was this you?" alert.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime
from typing import Any, Iterator
from urllib.parse import urlsplit, urlunsplit

import psycopg
from psycopg.rows import dict_row

from src.config import get_settings

CONFIRMED_FRAUD = """(
    t."analystLabel" = 'FRAUD'
    OR EXISTS (SELECT 1 FROM customer_alerts a WHERE a."transactionId" = t.id AND a.reply = 'NO')
)"""


def _conninfo(url: str) -> str:
    # Prisma URLs may carry options psycopg does not know (?schema=public): drop the query
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))


@contextmanager
def connect() -> Iterator[psycopg.Connection]:
    with psycopg.connect(_conninfo(get_settings().database_url), row_factory=dict_row, autocommit=True) as conn:
        conn.read_only = True
        yield conn


def load_transaction(conn: psycopg.Connection, tx_id: str) -> dict[str, Any] | None:
    return conn.execute(
        """
        SELECT t.*, m.name AS "merchantName",
               c."avgAmount" AS "customerAvgAmount", c."stdAmount" AS "customerStdAmount",
               c."txPerDay" AS "customerTxPerDay", c."knownDevices" AS "customerKnownDevices",
               c."usualMerchants" AS "customerUsualMerchants"
        FROM transactions t
        JOIN merchants m ON m.id = t."merchantId"
        JOIN customers c ON c.id = t."customerId"
        WHERE t."txId" = %s
        """,
        (tx_id,),
    ).fetchone()


def customer_history(conn: psycopg.Connection, customer_id: str, before: datetime, days: int = 30, limit: int = 300) -> list[dict[str, Any]]:
    """The customer's payments before this one (newest first)."""
    return conn.execute(
        f"""
        SELECT t."txId", t.timestamp, t.amount, t.currency, t.channel, t.hour, t."isNight",
               t."deviceId", t."merchantId", m.name AS "merchantName", t.category, t."highRiskMcc",
               t."riskLevel", t.decision, t."analystLabel", {CONFIRMED_FRAUD} AS "confirmedFraud"
        FROM transactions t
        JOIN merchants m ON m.id = t."merchantId"
        WHERE t."customerId" = %s AND t.timestamp < %s AND t.timestamp >= %s - make_interval(days => %s)
        ORDER BY t.timestamp DESC
        LIMIT %s
        """,
        (customer_id, before, before, days, limit),
    ).fetchall()


def fraud_links(conn: psycopg.Connection, tx_id: str, device_id: str, merchant_id: int, customer_id: str) -> dict[str, Any]:
    """Confirmed fraud cases that share this payment's device, merchant or customer."""
    row = conn.execute(
        f"""
        SELECT
          COUNT(*) FILTER (WHERE t."deviceId" = %(device)s)     AS device_cases,
          COUNT(*) FILTER (WHERE t."merchantId" = %(merchant)s) AS merchant_cases,
          COUNT(*) FILTER (WHERE t."customerId" = %(customer)s) AS customer_cases,
          COUNT(DISTINCT t."customerId") FILTER (WHERE t."deviceId" = %(device)s) AS device_customers,
          (ARRAY_AGG(t."txId" ORDER BY t.timestamp DESC) FILTER (WHERE t."deviceId" = %(device)s))[1:3]     AS device_examples,
          (ARRAY_AGG(t."txId" ORDER BY t.timestamp DESC) FILTER (WHERE t."merchantId" = %(merchant)s))[1:3] AS merchant_examples
        FROM transactions t
        WHERE t."txId" <> %(tx)s AND {CONFIRMED_FRAUD}
          AND (t."deviceId" = %(device)s OR t."merchantId" = %(merchant)s OR t."customerId" = %(customer)s)
        """,
        {"tx": tx_id, "device": device_id, "merchant": merchant_id, "customer": customer_id},
    ).fetchone()
    other_customers = conn.execute(
        """SELECT COUNT(DISTINCT "customerId") AS n FROM transactions WHERE "deviceId" = %s AND "customerId" <> %s""",
        (device_id, customer_id),
    ).fetchone()
    result = dict(row or {})
    result["device_other_customers"] = (other_customers or {}).get("n", 0)
    return result


def confirmed_fraud_cases(conn: psycopg.Connection, limit: int = 1000) -> list[dict[str, Any]]:
    """Confirmed fraud cases, newest first, with the facts worth remembering for the knowledge base."""
    return conn.execute(
        f"""
        SELECT t."txId", t."customerId", t.timestamp, t.amount, t.currency, t.channel, t.category,
               t."deviceId", t."isNewDevice", t."isNight", t."amountToAvgRatio", t."geoDistance",
               t."txCount1h", m.name AS "merchantName", t."labelNote", t."analystLabel",
               i.summary AS "investigationSummary",
               EXISTS (SELECT 1 FROM customer_alerts a WHERE a."transactionId" = t.id AND a.reply = 'NO') AS "customerDenied"
        FROM transactions t
        JOIN merchants m ON m.id = t."merchantId"
        LEFT JOIN investigations i ON i."transactionId" = t.id
        WHERE {CONFIRMED_FRAUD}
        ORDER BY t.timestamp DESC
        LIMIT %s
        """,
        (limit,),
    ).fetchall()

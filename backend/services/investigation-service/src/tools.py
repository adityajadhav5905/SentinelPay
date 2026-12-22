"""
Evidence tools of the investigation agent (CLAUDE.md section 8).

  model_scores       - the ML result: XGBoost probability, SHAP reasons, Isolation Forest flags
  customer_baseline  - this payment against the customer's own history (behavioural comparison)
  fraud_links        - links to confirmed fraud: same device, merchant or customer
  knowledge_search   - RAG over the knowledge base (typologies, policy, regulations, past cases)

Each tool returns Evidence: one plain-language finding for the agent and the console, plus
the facts behind it. The functions here are pure (they take the rows), so they are easy to test;
the database and the knowledge base are reached through a Toolbox (see agent.py).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

WALLET_OR_TRANSFER = {"Digital Wallets", "Money Transfer"}


@dataclass
class Evidence:
    tool: str
    finding: str
    risk_points: int = 0  # how strongly it points to fraud (rough, used by the fallback)
    genuine_points: int = 0  # how strongly it points to a genuine payment
    facts: dict[str, Any] = field(default_factory=dict)
    # Short phrases for the rule-based summary: (weight, text); positive = towards fraud
    highlights: list[tuple[int, str]] = field(default_factory=list)

    def public(self) -> dict[str, str]:
        return {"tool": self.tool, "finding": self.finding}


def money(x: float | None) -> str:
    return "n/a" if x is None else f"₹{x:,.2f}"


def pct(p: float | None) -> str:
    return "n/a" if p is None else f"{p * 100:.1f}%"


# ---------------------------------------------------------------------------
# Signals: the payment's facts as tags, used to pick fraud typologies (hybrid RAG)
# ---------------------------------------------------------------------------

def payment_signals(tx: dict[str, Any], history: list[dict[str, Any]]) -> set[str]:
    s: set[str] = set()
    ratio = tx.get("amountToAvgRatio") or 0
    gap = tx.get("timeSinceLastTxnMin")
    if tx.get("isNewDevice"):
        s.add("new_device")
    if (tx.get("txCount1h") or 0) >= 4 or (gap is not None and gap <= 3):
        s.add("velocity")
    if ratio and ratio < 0.6:
        s.add("small_amount")
    if ratio >= 1.6:
        s.add("large_amount")
    if ratio >= 3:
        s.add("amount_spike")
    if tx.get("isNight"):
        s.add("night")
    if gap is None or gap >= 300:
        s.add("long_gap")
    if (tx.get("geoDistance") or 0) >= 80:
        s.add("far_from_home")
    if tx.get("channel") != "POS":
        s.add("online")
    if tx.get("currency") not in (None, "USD"):
        s.add("foreign_currency")
    if tx.get("highRiskMcc"):
        s.add("high_risk_mcc")
    if (tx.get("visitCount") or 0) >= 2:
        s.add("repeat_merchant")
    if tx.get("category") in WALLET_OR_TRANSFER:
        s.add("wallet_or_transfer")
    if any(r.get("code") == "IMPOSSIBLE_TRAVEL" for r in (tx.get("decisionReasons") or [])):
        s.add("impossible_travel")

    if history:
        if tx.get("channel") != "POS" and not any(h["channel"] != "POS" for h in history):
            s.add("new_channel_for_customer")
        avg_daily = (tx.get("customerTxPerDay") or 0) * (tx.get("customerAvgAmount") or 0)
        if avg_daily and (tx.get("amount24h") or 0) + tx["amount"] > 2.5 * avg_daily:
            s.add("high_daily_total")
        known_device = tx.get("deviceId") in (tx.get("customerKnownDevices") or [])
        usual_merchant = tx.get("merchantId") in (tx.get("customerUsualMerchants") or [])
        if known_device and usual_merchant and tx.get("channel") == "POS" and tx.get("currency") == "USD":
            s.add("known_context")
    return s


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------

def _first_items(text: str | None, n: int = 2) -> str:
    items = [x.strip() for x in (text or "").split(". ") if x.strip()]
    return "; ".join(x.rstrip(".") for x in items[:n]) or "unusual values"


def model_scores(tx: dict[str, Any]) -> Evidence:
    level = tx.get("riskLevel")
    p = tx.get("fraudProbability")
    reasons = [r.get("text") for r in (tx.get("riskReasons") or []) if r.get("text")][:3]
    parts: list[str] = []
    highlights: list[tuple[int, str]] = []
    if level:
        parts.append(f"XGBoost rated it {level.lower()} risk with a fraud probability of {pct(p)} (expected loss {money(tx.get('expectedLoss'))})")
    else:
        parts.append("XGBoost has no result for this payment")
    if reasons:
        parts.append("the largest SHAP contributions were: " + "; ".join(reasons))
        highlights.append((2 if level in ("MEDIUM", "HIGH") else 0, "model reasons: " + ", ".join(r[:1].lower() + r[1:] for r in reasons)))
    if tx.get("anomalySeverity"):
        parts.append(f"the Isolation Forest also rated it {tx['anomalySeverity'].lower()} ({_first_items(tx.get('anomalyExplanation'))})")
    rules = [r["text"] for r in (tx.get("decisionReasons") or []) if r.get("code") == "IMPOSSIBLE_TRAVEL"]
    if rules:
        parts.append(rules[0])
        highlights.append((3, "impossible travel between two in-store payments"))
    risk = {"HIGH": 3, "MEDIUM": 2}.get(level or "", 0) + (1 if tx.get("anomalySeverity") else 0) + (2 if rules else 0)
    return Evidence(
        "model_scores",
        "; ".join(parts) + ".",
        risk_points=risk,
        genuine_points=1 if level == "LOW" and not tx.get("anomalySeverity") and not rules else 0,
        facts={"risk_level": level, "fraud_probability": p, "shap": reasons},
        highlights=highlights,
    )


RECENT_HOURS = 24


def split_history(tx: dict[str, Any], history: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(baseline, recent): payments older than 24 hours describe the customer's normal behaviour;
    the last 24 hours may already contain the suspicious activity (a bot burst, a takeover), so they
    are reported separately and never treated as normal."""
    cutoff = tx["timestamp"] - timedelta(hours=RECENT_HOURS)
    baseline = [h for h in history if h["timestamp"] < cutoff]
    recent = [h for h in history if h["timestamp"] >= cutoff]
    return baseline, recent


def customer_baseline(tx: dict[str, Any], history: list[dict[str, Any]]) -> Evidence:
    """Behavioural comparison with the customer's own normal behaviour (30 days, minus the last 24 hours)."""
    baseline, recent = split_history(tx, history)
    n = len(baseline)
    avg = tx.get("customerAvgAmount") or 0
    std = tx.get("customerStdAmount") or 0
    amount = tx["amount"]
    z = (amount - avg) / std if std else 0.0

    findings: list[str] = []
    hl: list[tuple[int, str]] = []
    risk = genuine = 0

    if avg:
        ratio = amount / avg
        findings.append(f"amount {money(amount)} is {ratio:.1f}x the customer's average of {money(avg)} (z-score {z:.1f})")
        if ratio >= 3:
            risk += 2
            hl.append((3, f"{ratio:.1f}x the usual amount"))
        elif ratio >= 1.6:
            risk += 1
            hl.append((1, f"{ratio:.1f}x the usual amount"))
        elif ratio < 0.6:
            hl.append((0, f"small amount ({ratio:.1f}x the usual)"))
    largest = max((h["amount"] for h in baseline), default=None)
    if largest is not None and amount > largest:
        findings.append(f"larger than any of their {n} earlier payments (previous largest {money(largest)})")
        risk += 1

    # Device: ingestion's definition (not a known device, first seen less than 24 hours ago)
    device = tx.get("deviceId")
    recent_on_device = sum(1 for h in recent if h["deviceId"] == device)
    if tx.get("isNewDevice"):
        extra = f", and it has made {recent_on_device} of their payments in the last 24 hours" if recent_on_device else ""
        findings.append(f"device {device} is new for this customer{extra}")
        risk += 2
        hl.append((3, "a device the customer has never used" + (f" ({recent_on_device} payments from it in 24 hours)" if recent_on_device else "")))
    else:
        findings.append(f"device {device} is one of the customer's known devices")
        genuine += 1
        hl.append((-2, "a known device"))

    visits = sum(1 for h in baseline if h["merchantId"] == tx.get("merchantId"))
    if visits:
        findings.append(f"{tx.get('merchantName')} is a merchant they use ({visits} earlier payments)")
        genuine += 1
        hl.append((-1, "a merchant they already use"))
    elif tx.get("merchantId") in (tx.get("customerUsualMerchants") or []):
        findings.append(f"{tx.get('merchantName')} is one of the usual merchants in their profile")
        genuine += 1
        hl.append((-1, "a merchant they already use"))
    else:
        findings.append(f"first payment at {tx.get('merchantName')}")

    if baseline:
        online_share = sum(1 for h in baseline if h["channel"] != "POS") / n
        foreign_share = sum(1 for h in baseline if h["currency"] != "USD") / n
        night_share = sum(1 for h in baseline if h["isNight"]) / n
        if tx.get("channel") != "POS":
            if online_share == 0:
                findings.append(f"first {tx['channel']} (online) payment: all {n} earlier payments were in-store")
                risk += 2
                hl.append((2, f"their first online ({tx['channel']}) payment"))
            else:
                findings.append(f"{online_share:.0%} of their earlier payments were online, so the channel is familiar")
                hl.append((-1, "an online channel they already use"))
        if tx.get("currency") not in (None, "USD"):
            if foreign_share == 0:
                findings.append(f"first payment in {tx['currency']}: all earlier payments were in USD")
                risk += 2
                hl.append((2, f"their first payment in {tx['currency']}"))
            else:
                genuine += 1
        if tx.get("isNight"):
            if night_share == 0:
                findings.append(f"night-time payment at {tx.get('hour'):02d}:00, and the customer has never paid at night before")
                risk += 2
                hl.append((2, f"a night-time payment at {tx.get('hour'):02d}:00, which they never make"))
            else:
                findings.append(f"night-time payment, but {night_share:.0%} of their payments are at night")
    else:
        findings.append("no payments older than 24 hours on record, so only the customer's profile "
                        "(average amount, known devices, usual merchants) is compared")

    count_1h = tx.get("txCount1h") or 0
    findings.append(f"{count_1h} payments in the previous hour, {len(recent)} in the last 24 hours, {money(tx.get('amount24h'))} spent in the last 24 hours")
    if count_1h >= 4:
        risk += 1
        hl.append((2, f"{count_1h} payments in the previous hour"))

    text = "; ".join(findings)
    return Evidence(
        "customer_baseline",
        text[:1].upper() + text[1:] + ".",
        risk_points=risk,
        genuine_points=genuine,
        facts={"baseline_payments": n, "recent_payments": len(recent), "z_score": round(z, 2) if not math.isnan(z) else None},
        highlights=hl,
    )


def fraud_link_evidence(links: dict[str, Any]) -> Evidence:
    dev = links.get("device_cases") or 0
    mer = links.get("merchant_cases") or 0
    cus = links.get("customer_cases") or 0
    others = links.get("device_other_customers") or 0
    parts: list[str] = []
    risk = 0
    if dev:
        parts.append(f"the device appears in {dev} confirmed fraud case(s) ({', '.join(links.get('device_examples') or [])})")
        risk += 3
    if others:
        parts.append(f"the device has also been used by {others} other customer(s)")
        # In the dataset 90% of genuine devices belong to one customer, while the devices
        # behind fraud are shared by a median of 12; light sharing (family) is common enough
        # that it only weighs a little.
        risk += 1 if others < 5 else 2
    if mer:
        parts.append(f"the merchant appears in {mer} confirmed fraud case(s) ({', '.join(links.get('merchant_examples') or [])})")
        risk += 1 if mer < 3 else 2
    if cus:
        parts.append(f"this customer already has {cus} confirmed fraud case(s)")
        risk += 1
    finding = ("; ".join(parts) if parts else "no links to confirmed fraud: the device, merchant and customer appear in no confirmed case")
    hl: list[tuple[int, str]] = []
    if dev:
        hl.append((4, f"the device appears in {dev} confirmed fraud case(s)"))
    if others:
        hl.append((1 if others < 5 else 2, f"the device is shared with {others} other customer(s)"))
    if mer:
        hl.append((1, f"the merchant appears in {mer} confirmed fraud case(s)"))
    if not parts:
        hl.append((-1, "no links to confirmed fraud"))
    return Evidence("fraud_links", finding[0].upper() + finding[1:] + ".", risk_points=risk, facts=dict(links), highlights=hl)


def knowledge_evidence(passages: list[Any]) -> Evidence:
    if not passages:
        return Evidence("knowledge_search", "The knowledge base returned nothing relevant.")
    names = [p.source()["title"] for p in passages]
    return Evidence("knowledge_search", "Relevant knowledge: " + "; ".join(names) + ".", facts={"ids": [p.id for p in passages]})


def describe_for_search(tx: dict[str, Any]) -> str:
    """The payment in words, used to search past cases."""
    bits = [
        f"{tx.get('channel')} payment in {tx.get('currency')}",
        f"at {tx.get('merchantName')} ({tx.get('category')})",
        f"{(tx.get('amountToAvgRatio') or 0):.1f}x the customer's average",
        f"{(tx.get('geoDistance') or 0):.0f} map units from home",
    ]
    if tx.get("isNewDevice"):
        bits.append("new device")
    if tx.get("isNight"):
        bits.append("at night")
    if (tx.get("txCount1h") or 0) >= 4:
        bits.append(f"{tx['txCount1h']} payments in the previous hour")
    return ", ".join(bits)

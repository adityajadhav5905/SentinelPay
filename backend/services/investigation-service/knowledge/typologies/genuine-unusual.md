---
id: typology-genuine-unusual
title: Genuine but unusual purchase (avoiding false alarms)
kind: typology
signals: amount_spike, large_amount, known_context
---

## Pattern
A genuine customer makes a purchase that is unusual for them, for example a festive purchase at 4x their usual amount, but at a merchant they already use, on their own known device, in their usual channel and currency.

## How to investigate
- Everything except the amount matches the customer's history: known device, usual merchant, usual channel and currency, daytime.
- Unusual is not the same as fraud. Blocking such payments harms good customers and is the main weakness of anomaly detection on its own.

## Typical action
Approve. If the amount is very large, a light verification is acceptable, but not a block.

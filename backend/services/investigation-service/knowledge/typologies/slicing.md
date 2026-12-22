---
id: typology-slicing
title: Slicing (many mid-sized payments)
kind: typology
signals: velocity, high_daily_total, wallet_or_transfer
---

## Pattern
A large amount is split into many mid-sized payments within a short time, often to digital wallets or money transfer merchants, to stay under per-payment limits and alerts.

## How to investigate
- Add up the customer's payments in the last hour and last 24 hours and compare with the customer's normal daily spending.
- Count payments to wallet and money transfer merchants.
- Each payment on its own looks normal; the evidence is in the total and the pace.

## Typical action
Verify with the customer when the 24-hour total is far above normal. Block when the payments go to merchants linked to confirmed fraud.

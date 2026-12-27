---
id: typology-s5
title: High-risk merchant splurge (dataset S5)
kind: typology
signals: high_risk_mcc, large_amount
---

## Pattern
A larger than usual payment at a high-risk merchant category: jewellery (MCC 5944), digital wallets (MCC 6051) or gambling (MCC 7995). Fraudsters favour these because the goods or balances are easy to resell or move.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 138 payments, all at high-risk merchants. Median amount 1.77x the customer's average (about 323 in dataset units), 66% online, 68% in a foreign currency.
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment. A third of genuine payments are also at these merchant categories, so the category alone is weak evidence.

## How to investigate
- Compare the amount with the customer's earlier payments in the same category.
- A first-ever payment in a high-risk category at a high amount is much stronger evidence than a repeat purchase.

## Typical action
Verify with the customer. Block when it also comes from a new device or in a foreign currency.

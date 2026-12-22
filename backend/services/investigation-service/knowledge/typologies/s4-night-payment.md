---
id: typology-s4
title: Night-time payment (dataset S4)
kind: typology
signals: night, long_gap
---

## Pattern
An otherwise ordinary payment made between 1 AM and 5 AM.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 72 payments, all at night. Amounts are ordinary (median 1.00x the customer's average) and the merchant is not unusually far (median 52 units). The customer had usually been inactive for hours (median 500 minutes). 57% online, 65% in a foreign currency.
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment. Night payments are very rare for genuine customers in this data.

## How to investigate
- Check whether the customer has any history of night-time payments.
- Night alone with a normal amount is a soft signal; with a foreign currency or online channel it is much stronger.

## Typical action
Verify with the customer.

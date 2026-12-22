---
id: typology-s1
title: Night spree away from home (dataset S1)
kind: typology
signals: night, long_gap, far_from_home, large_amount
---

## Pattern
A card is used in the early hours (around 1 AM to 5 AM) at a merchant far from the customer's home area, for clearly more than the customer usually spends.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 57 payments. 63% at night, median amount 1.69x the customer's average, median distance from home 68 map units, 70% online and 67% in a foreign currency. The customer had usually been inactive for hours before (median 436 minutes since the previous payment).
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment.

## How to investigate
- Check whether the customer has ever paid at night before.
- Compare the amount with the customer's average and largest earlier payments.
- A long quiet period followed by a large night-time payment far from home is typical of a stolen card used after the owner has gone to sleep.

## Typical action
Verify with the customer before releasing. Block when it combines with a new device, a foreign currency or a high-risk merchant.

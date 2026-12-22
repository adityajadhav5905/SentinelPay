---
id: typology-s2
title: Far-away merchant (dataset S2)
kind: typology
signals: far_from_home
---

## Pattern
A payment at a merchant at the far edge of the map, much further from home than the customer normally goes.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 19 payments, so the evidence is thin. Median distance from home 98 map units (genuine median 50), median amount 1.18x the customer's average, 63% online, 79% in a foreign currency.
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment.

## How to investigate
- Look at how far from home the customer's earlier payments were. A customer who often pays far away is not unusual.
- Distance alone is weak evidence: many genuine customers in this data pay 60 or more units from home.

## Typical action
Verify when the distance is combined with another signal (foreign currency, online, new device). Distance on its own is not a reason to block.

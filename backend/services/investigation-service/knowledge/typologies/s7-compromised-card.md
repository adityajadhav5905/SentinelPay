---
id: typology-s7
title: Compromised card with normal-looking payments (dataset S7)
kind: typology
signals: online, foreign_currency, far_from_home
---

## Pattern
The card details have been stolen and are used for payments that look normal in amount and timing, at merchants away from the customer's home. This is the most common fraud type in the data and the hardest to see in a single payment.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 1,717 payments, 82% of all fraud. Amounts are normal (median 1.01x the customer's average), daytime, normal pace (median 17 minutes since the previous payment). The difference is in how and where: 67% online and 65% in a foreign currency, against 3% of genuine payments, and merchants further from home (median 62 units against 50).
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment.

## How to investigate
- The amount will not help. Look at the channel and currency: an online payment in EUR or GBP from a customer who always pays in-store in USD is the key signal.
- Check whether the device and merchant appear in other confirmed fraud cases.
- Look at the customer's recent payments for other online foreign-currency payments: card details are usually used more than once.

## Typical action
Verify with the customer. Block when the device or merchant is linked to confirmed fraud.

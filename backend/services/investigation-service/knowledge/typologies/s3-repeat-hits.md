---
id: typology-s3
title: Repeat hits at one merchant (dataset S3)
kind: typology
signals: repeat_merchant, velocity
---

## Pattern
The same merchant, away from the customer's home area, is charged several times within a few minutes.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 51 payments. Median 4 payments by the customer in the previous hour (genuine median 2), median 15 minutes since the previous payment, amounts close to normal (1.02x), 65% online, 69% in a foreign currency.
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment.

## How to investigate
- Count the payments to this merchant in the last hour and last 24 hours.
- Check whether the merchant is one of the customer's usual merchants.
- Repeated charges at an unfamiliar merchant suggest a stolen card being used until it is declined.

## Typical action
Verify with the customer. Block if the customer cannot be reached and the charges keep coming.

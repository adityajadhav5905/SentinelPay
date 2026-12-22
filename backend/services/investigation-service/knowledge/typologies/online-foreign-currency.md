---
id: typology-online-foreign
title: Online payments in a foreign currency (dataset-wide signal)
kind: typology
signals: online, foreign_currency, new_channel_for_customer
---

## Pattern
Across every fraud type in the data, the strongest single difference from genuine behaviour is the channel and currency. Card details stolen online are used online, often by fraudsters abroad.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 66% of fraud is online (Web or Mobile) and 65% is in EUR or GBP. Only 3% of genuine payments are online and 3% in a foreign currency; in this data the two go together (online payments are the non-USD ones).

## How to investigate
- Check the customer's history: has the customer ever paid online or in a foreign currency before?
- An online foreign-currency payment from a customer who has only ever paid in-store is strong evidence on its own.
- A customer with a history of online foreign-currency payments is far less suspicious.

## Typical action
Verify when the customer has no such history. Block when a new device is also involved.

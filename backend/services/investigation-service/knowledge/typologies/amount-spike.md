---
id: typology-amount-spike
title: Amount spike
kind: typology
signals: amount_spike, large_amount
---

## Pattern
A payment many times larger than the customer's usual amount, for example 10x the average. Typical of account takeover, where the fraudster tries to move as much as possible before being noticed.

## Profile in the training data
In the genuine training data no payment is more than 2.9x the customer's own average, so anything far above that is outside the genuine range.

## How to investigate
- Compare with the customer's average and with the largest payment they have made.
- Check whether the merchant and device are the customer's usual ones. A large payment at a usual merchant on a known device can be a genuine big purchase (see the genuine but unusual purchase entry).

## Typical action
Verify with the customer. Block if the device is new or the merchant is unfamiliar.

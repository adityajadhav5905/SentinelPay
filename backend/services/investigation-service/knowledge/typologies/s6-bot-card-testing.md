---
id: typology-s6
title: Bot card testing (dataset S6)
kind: typology
signals: new_device, velocity, small_amount
---

## Pattern
A script tests stolen card details with a burst of small payments from a new device, to find out which cards still work before using them for larger amounts.

## Profile in the training data
Measured on dataset/FraudX_SimS.csv (713,995 payments, January 2024). 90 payments, all from a device the customer had never used (100% new device). Amounts are small (median 0.48x the customer's average) and payments come fast (median 2 minutes apart, about 3 in the previous hour).
Genuine payments for comparison: 3% online, 3% in a foreign currency, almost none at night, median amount 1.0x the customer's average, 4% on a new device, median 18 minutes since the previous payment.

## How to investigate
- Check the device: is it new, and has it been seen on other confirmed fraud cases?
- Count the payments in the last hour and how close together they are.
- Small amounts do not mean low risk here: a successful test is usually followed by a large fraudulent payment.

## Typical action
Block. Card testing on a new device is a strong fraud signal, and the customer should be contacted to replace the card.

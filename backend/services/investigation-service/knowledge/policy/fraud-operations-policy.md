---
id: policy-fraud-operations
title: Fraud operations policy (written for the SentinelPay project)
kind: policy
---

## About this document
This policy was written for the SentinelPay final year project to describe how the bank in the demo handles risky payments. It is not the policy of a real bank.

## Decisions
- Approved: the payment goes through. Low-risk payments are approved automatically.
- Flagged: the payment is held and the customer is asked "Was this you?". Medium risk, or a deterministic rule such as impossible travel, leads here.
- Blocked: the payment is stopped. High risk leads here directly.
- Verified: the customer confirmed a flagged or blocked payment, and it was released.

## Who can change a decision
- The fraud models and the deterministic rules set the first decision.
- The investigation agent can only make a decision stricter: a flagged payment can become blocked, and an approved payment from the audit sample can become flagged. It needs a confidence of at least 60%.
- The agent never releases a held payment. Only the customer's own confirmation releases it.
- A customer who says a payment was not theirs has it blocked.

## Evidence the agent should weigh
- The fraud model's probability and its SHAP reasons.
- The customer's own history: usual amount, devices, merchants, channel and currency, time of day.
- Links to confirmed fraud: the same device or merchant in cases staff confirmed as fraud.
- Known fraud patterns from the knowledge base.
A single weak signal (distance from home, a high-risk merchant category) is not enough to block. Several independent signals, or a link to confirmed fraud, are.

## Recommendations
- Approve: the evidence points to a genuine payment.
- Verify: the payment could be genuine, but the customer should confirm it.
- Block: strong evidence of fraud, or a link to confirmed fraud.

## Audit sample
A random 2% of approved payments is also investigated, to find fraud the models missed. An audit can at most flag the payment, because it has already gone through: the customer is then contacted to confirm it.

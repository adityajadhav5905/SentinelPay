---
id: typology-impossible-travel
title: Impossible travel
kind: typology
signals: impossible_travel
---

## Pattern
Two in-store (card-present) payments so far apart and so close in time that one person could not have made both. It suggests a cloned card being used in a second place.

## Notes for this data
The dataset's 0-100 map is not real geography: genuine customers often pay 100 map units apart within minutes. The bank's rule therefore only fires for jumps of at least 117 units within 10 minutes between in-store payments, which 0.05% of genuine payments reach.

## How to investigate
- Check both payments: were both in-store, and on which devices?
- Look for other payments near either location in the hour around them.

## Typical action
Verify with the customer. Block the card if the customer confirms they did not make one of the payments.

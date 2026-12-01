---
"effect": patch
---

When a keyed `Component.provide` supplies `Query.layer()`, changing the key now disposes the old cache and interrupts its in-flight fetches. Queries in that subtree use a new, empty cache, so unchanged query arguments no longer reuse results from the previous key.

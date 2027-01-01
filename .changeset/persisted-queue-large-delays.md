---
"effect": patch
---

Fix `PersistedQueue` SQL stores redelivering failed elements after an infinite retry delay, and losing or rejecting offers with very large delays, by capping delays at 50 years.

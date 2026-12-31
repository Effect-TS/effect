---
"effect": patch
---

Fix `PersistedQueue` never redelivering a failed element when its `retrySchedule` dies, by retrying with the default schedule and logging a warning.

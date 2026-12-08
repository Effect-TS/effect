---
"effect": patch
---

Keep cluster runners stable when lock storage is slow by sharing one lock refresh across persisted replies, bulk-releasing shards acquired during lock failures, and requiring empty refreshes to use the same lock path before re-registering.

---
"effect": patch
---

Keep cluster runners stable when lock storage is slow: shard lock checks for persisted replies share one refresh, shards acquired after lock storage becomes unhealthy are released together, and a runner whose lock connection cannot complete a refresh no longer re-registers.

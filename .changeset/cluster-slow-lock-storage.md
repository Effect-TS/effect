---
"effect": patch
---

Keep cluster runners stable when lock storage is slow, and unregister a runner whose shard acquisitions keep failing so peers can take its shards.

Persisted reply checks now call `RunnerStorage.refresh` with a third `options` argument, `{ heartbeat: false }`; custom `RunnerStorage` and `RunnerStorage.Encoded` wrappers should forward it, or reply checks keep writing the runner heartbeat.

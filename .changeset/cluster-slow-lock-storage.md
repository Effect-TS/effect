---
"effect": patch
---

Keep cluster runners stable when lock storage is slow. `SqlRunnerStorage` runs lock connection operations one at a time and starts each deadline once the operation has the connection. Persisted replies check shard ownership with the new optional `RunnerStorage.confirm`, which skips the runner heartbeat and shares one lock check across shards. Shards acquired while lock storage is failing are released in bulk, and an empty refresh takes the same lock path as a full one.

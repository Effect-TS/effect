---
"effect": patch
---

Keep cluster runners stable when lock storage is slow. `SqlRunnerStorage` runs lock connection operations one at a time and starts each deadline once the operation has the connection. An operation whose caller gives up after it started still runs to its deadline, so a stuck lock session is replaced instead of reused. When an acquisition finishes after Sharding stopped waiting for it, Sharding releases the shards it took and starts no other acquisition until then. Persisted replies check shard ownership with the new optional `RunnerStorage.confirm`, which skips the runner heartbeat and shares one lock check across shards. Each reply's check now starts after the reply asks, and a `confirm` on a closed storage fails instead of waiting forever. Shards acquired while lock storage is failing are released in bulk, and an empty refresh takes the same lock path as a full one.

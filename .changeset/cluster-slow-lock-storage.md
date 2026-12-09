---
"effect": patch
---

Keep cluster runners stable when lock storage is slow. `SqlRunnerStorage` runs lock connection operations one at a time and starts each deadline once the operation has the connection. An operation whose caller gives up after it started still runs to its deadline, so a stuck lock session is replaced instead of reused. Persisted replies check shard ownership with the new optional `RunnerStorage.confirm`, which skips the runner heartbeat and shares one lock check across shards. Each reply's check now starts after the reply asks. Shards acquired while lock storage is failing are released in bulk, and an empty refresh takes the same lock path as a full one.

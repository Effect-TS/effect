---
"effect": patch
---

Keep cluster runners stable when lock storage is slow. `SqlRunnerStorage` runs lock connection operations one at a time and starts each deadline once the operation has the connection. An operation whose caller gives up after it started still runs to its deadline, so a stuck lock session is replaced instead of reused. An acquisition that finishes after Sharding stopped waiting for it is still recorded, and its shards are released if they are no longer assigned. One still running after `shardLockExpiration` is interrupted and acquisition resumes. Once that call ends, the shards it took, or all it asked for if it was interrupted, are released unless the runner holds them again. Persisted replies check shard ownership with `RunnerStorage.refresh(address, shardIds, { heartbeat: false })`, which skips the runner heartbeat and shares one lock check across shards. Each reply's check now starts after the reply asks, and one on a closed storage fails instead of waiting forever. Shards acquired while lock storage is failing are released in bulk, and an empty refresh takes the same lock path as a full one.

Custom `RunnerStorage` and `RunnerStorage.Encoded` wrappers should forward the new third `options` argument of `refresh`. A wrapper that drops it still works, but reply checks then write the heartbeat again, as before this release.

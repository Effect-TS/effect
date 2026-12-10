---
"effect": patch
---

Keep cluster runners from losing their shard locks when the database is slow: shards acquired during a lock outage are released together, an empty `refresh` that follows a failed lock operation or heartbeat runs on the lock connection like any other, and persisted reply checks share lock queries.

Reply checks now call `RunnerStorage.refresh` with a third `options` argument, `{ heartbeat: false }`; custom `RunnerStorage` and `RunnerStorage.Encoded` wrappers should forward it, or reply checks keep writing the runner heartbeat.

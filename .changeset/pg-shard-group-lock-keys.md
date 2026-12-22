---
"effect": minor
---

Key PostgreSQL advisory shard locks in `SqlRunnerStorage` by shard group, so runners with different `availableShardGroups` no longer block each other's shards or acquire the same shard.

This changes the PostgreSQL advisory-lock format. Stop every runner that uses PostgreSQL advisory locks before starting upgraded runners; a rolling deploy is unsafe because old and new runners use different lock keys and can both acquire the same shard.

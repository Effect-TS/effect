---
"effect": patch
---

Add `PersistedQueue.layerMigrationsSql`, `migrationsSql`, `makeStorageSql` and `layerStorageSql` so SQL queue migrations can run in a deploy step and workers can start without migrating.

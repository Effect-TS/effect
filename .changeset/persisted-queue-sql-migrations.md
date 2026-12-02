---
"effect": patch
---

Add `PersistedQueue.migrationsSql` and `layerMigrationsSql` to run SQL queue migrations during deployment, and `makeStorageSql` and `layerStorageSql` to start workers without migrating. Existing `makeStoreSql` and `layerStoreSql` callers still migrate on startup.

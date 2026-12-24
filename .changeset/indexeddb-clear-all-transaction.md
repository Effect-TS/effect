---
"@effect/platform-browser": patch
---

Fix `IndexedDbQueryBuilder.clearAll` committing the surrounding `withTransaction`, which broke later queries and prevented rollback.

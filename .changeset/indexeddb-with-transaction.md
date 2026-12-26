---
"@effect/platform-browser": patch
---

Fix `IndexedDbQueryBuilder.withTransaction` committing early when a fiber yields or forks, and hanging when the transaction finishes before the effect.

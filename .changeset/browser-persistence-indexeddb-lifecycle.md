---
"@effect/platform-browser": minor
---

Fix `BrowserPersistence` to close IndexedDB connections on `versionchange`, support interruptible layer acquisition, and roll back failed `setMany` batches. `layerBackingIndexedDb` and `layerIndexedDb` now expose `PersistenceError` in their layer error channel when opening IndexedDB fails.

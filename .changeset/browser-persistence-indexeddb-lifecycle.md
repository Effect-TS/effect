---
"@effect/platform-browser": minor
---

Fix `BrowserPersistence` to release connections on `versionchange`, clean up interrupted acquisition, and roll back failed `setMany` batches. The error channel of `layerBackingIndexedDb` and `layerIndexedDb` changes from `never` to `PersistenceError`, so callers must now account for failures when opening IndexedDB.

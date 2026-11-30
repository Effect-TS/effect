---
"@effect/platform-browser": minor
---

Fix `BrowserPersistence` IndexedDB connection cleanup, interruptible acquisition, and typed failures for open and transaction errors.

`layerBackingIndexedDb` and `layerIndexedDb` now expose `PersistenceError` during acquisition. Handle it when building either layer.

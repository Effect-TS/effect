---
"@effect/platform-browser": patch
---

`BrowserKeyValueStore.layerIndexedDb` now fails with `KeyValueStoreError` instead of dying when IndexedDB cannot be opened or throws synchronously.

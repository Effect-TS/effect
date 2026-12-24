---
"@effect/platform-browser": patch
---

Fix opening an `IndexedDbDatabase` hanging when a migration fails after its upgrade transaction has finished.

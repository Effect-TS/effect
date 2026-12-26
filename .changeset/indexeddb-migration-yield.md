---
"@effect/platform-browser": patch
---

Fix `IndexedDbDatabase` migrations losing the upgrade transaction when a fiber yields or forks, and opening hanging when a migration fails after its transaction finished.

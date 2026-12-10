---
"effect": patch
---

`Persistable.exitSchema`, `serializeExit`, and `deserializeExit` now reuse cached exit schemas and JSON codecs across fresh `Persistable.Class` requests instead of rebuilding them on every call.

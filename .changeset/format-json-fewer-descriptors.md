---
"effect": patch
---

`Formatter.formatJson`, used by the JSON loggers, no longer creates a property descriptor for every key when checking objects for getters, where the engine supports `__lookupGetter__`.

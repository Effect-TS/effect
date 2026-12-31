---
"effect": patch
---

Fix `DateTime.startOf` and `DateTime.nearest` returning a time that is too late when the clocks skip the start of the requested part.

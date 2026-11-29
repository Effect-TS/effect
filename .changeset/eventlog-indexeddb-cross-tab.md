---
"effect": patch
---

`EventJournal.layerIndexedDb` now announces committed entries to other tabs sharing the database, so their `EventLog` invalidates `groupReactivity` keys without a server round trip.

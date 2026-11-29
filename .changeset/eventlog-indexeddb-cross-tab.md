---
"effect": patch
---

`EventJournal.layerIndexedDb` now announces committed entries to other tabs on the same database, so their `EventLog` invalidates `groupReactivity` keys without a server round trip.

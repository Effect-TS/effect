---
"effect": patch
---

Fix `Calendar` keeping a stale `shownMonth` when initial focus lands on a day before `SyncedMonth` runs, which prevented `DatePicker` from preserving focus across simultaneous `open` and `month` updates.

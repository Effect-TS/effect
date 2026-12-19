---
"effect": patch
---

Fix `DateTime.makeZonedFromString` reading back a named-zone string written by `DateTime.formatIsoZoned` a few seconds off when the zone's offset has seconds, such as `1900-01-01T05:21:10.000+05:21[Asia/Kolkata]` (`+05:21:10`). This also fixes `Schema.DateTimeZoned` JSON round trips for those dates.

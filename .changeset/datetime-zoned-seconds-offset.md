---
"effect": patch
---

Fix `DateTime.makeZonedFromString` and `Schema.DateTimeZoned` reading back `DateTime.formatIsoZoned` output a few seconds off when a named zone's historical offset has seconds, such as `1900-01-01T05:21:10.000+05:21[Asia/Kolkata]`.

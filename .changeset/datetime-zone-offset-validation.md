---
"effect": patch
---

Fix `DateTime.zoneFromString` accepting out-of-range UTC offsets such as `+25:00` or `+05:60` and strings with text before a trailing offset such as `+foo+03:00`. They now return `Option.none()`.

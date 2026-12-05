---
"effect": patch
---

Fix `DateTime.make` and `DateTime.makeUnsafe` for zoneless strings with a 12-hour time, such as `"1/15/2024 10:00 PM"`. They are now read as UTC like other zoneless strings, instead of failing because `"Z"` was appended after `PM`.

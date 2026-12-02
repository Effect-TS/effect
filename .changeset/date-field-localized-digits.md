---
"effect": patch
---

Fix `DateField` round-tripping for `yyyy-dd-mm` locales with localized digits so displayed dates preserve localized digits and parse back to the original date while still accepting explicit ISO input.

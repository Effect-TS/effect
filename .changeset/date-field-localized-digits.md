---
"effect": patch
---

Fix `DateField` swapping the day and month when pasting a displayed date with localized digits in `yyyy-dd-mm` locales. The display now uses slashes to avoid ambiguity with ISO input, which remains supported.

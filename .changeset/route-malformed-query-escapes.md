---
"effect": patch
---

Fix `Route.resolve` treating a URL as not found when a query pair has a malformed percent-escape; the bad pair is now ignored, or reported in `invalid` when it names an optional search field.

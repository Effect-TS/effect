---
"effect": patch
---

Encoding a `Schema.Class` instance with `onExcessProperty: "error"` now projects only its declared fields, so own properties added by class field initializers are no longer rejected as excess.

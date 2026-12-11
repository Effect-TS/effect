---
"effect": patch
---

Propagate constructor semantics through parametric `Schema` declarations (such as `Schema.Option`, `Schema.ReadonlyMap`, `Schema.Result`, and custom `Schema.declareConstructor` schemas) so `make` and `makeEffect` construct nested `Schema.Class` instances, apply nested constructor defaults, and accept their constructor input types. Validation failures for nested class inputs now point to the failing field path (for example `["value"]["n"]`) rather than rejecting the whole payload at the container key.

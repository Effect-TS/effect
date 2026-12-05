---
"effect": patch
---

Add `some`, `none`, `success` and `failure` methods to optics, so `Optic.id<S>().key("a").some()` replaces `.compose(Optic.some())`.

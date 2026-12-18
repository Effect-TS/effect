---
"effect": minor
---

Add `Brand.Nominal<Keys>`, a branded type that cannot be forged with an object literal containing a `"~effect/Brand"` field. Use it as the brand of a `Schema.Class` to keep instances from being created without the class constructor. `Brand.Brand.Brands` and `Brand.Brand.Extends` keep nominal brands nominal.

Add `Brand.Brand.Extends<B, Key>` for adding a brand key to the brands of an existing branded type, for example when a `Schema.Class` subclass created with `extend` should keep its base class brand and add its own.

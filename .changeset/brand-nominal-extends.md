---
"effect": minor
---

`Brand.Brand<Keys>` now also accepts objects whose values are `unique symbol` types. A string key `K` is stored as `K: K` and an object is stored as its own entries, so `Brand.Brand<"A" | { readonly B: typeof b }>` stores `{ readonly A: "A"; readonly B: typeof b }`. Every `unique symbol` written in a type literal is a distinct type, so two brands written separately as `{ readonly K: unique symbol }` are unrelated even when they use the same key. A value typed as plain `symbol` is rejected by `Brand.Brand.UniqueSymbols`, which `Brand.Brand`, `Brand.Nominal` and `Brand.Brand.Extends` use as a constraint.

Add `Brand.Nominal<Keys>`, a branded type that cannot be forged with an object literal containing a `"~effect/Brand"` field. It accepts the same keys as `Brand.Brand` and is assignable to `Brand.Brand` with the same keys. Use it as the brand of a `Schema.Class` to keep instances from being created without the class constructor. `Brand.Brand.Brands` and `Brand.Brand.Extends` keep nominal brands nominal.

Add `Brand.Brand.Extends<B, Key>` for adding a brand to the brands of an existing branded type, for example when a `Schema.Class` subclass created with `extend` should keep its base class brand and add its own.

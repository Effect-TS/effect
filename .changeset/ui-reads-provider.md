---
"effect": patch
---

Rename the `reads` entry key `owner` to `provider` in `effect/ui`, with `Component.SharedOwner` and `Component.Shared.Owner` becoming `Component.SharedProvider` and `Component.Shared.Provider`. Write `{ provider: Theme, optional: true }` and `{ provider: "self", optional: true }`.

---
"effect": minor
---

Use `Arbitrary.unfold` to generate dependent sequences and `TestModel` from `effect/testing` to check stateful systems against a reference model.

`Arbitrary.GenerationDiagnostic` now includes `InsufficientLength`. Check for `_tag === "UnsupportedPattern"` before reading `source` or `flags`.

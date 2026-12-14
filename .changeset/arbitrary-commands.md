---
"effect": minor
---

Use `Arbitrary.unfold` to generate and shrink sequences where each element depends on the preceding state.

`Arbitrary.GenerationDiagnostic` now includes `InsufficientLength`. Check for `_tag === "UnsupportedPattern"` before reading `source` or `flags`.

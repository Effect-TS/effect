---
"effect": minor
---

Added `Arbitrary.unfold` to generate and shrink state-dependent sequences. `Arbitrary.GenerationDiagnostic` now includes `InsufficientLength`, so narrow on `_tag === "UnsupportedPattern"` before reading `source` or `flags`.

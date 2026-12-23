---
"@effect/vitest": patch
---

`addEqualityTesters` now registers a Vitest equality tester that compares values implementing `Equal` with `Equal.equals`, so `toEqual` works for equal `HashMap`, `HashSet` and other `Equal` values.

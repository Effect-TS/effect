---
"@effect/vitest": patch
---

Fix `addEqualityTesters` registering nothing, so `expect` matchers compare values such as `HashMap`, `HashSet`, and `Redacted` with `Equal.equals`.

---
"@effect/vitest": patch
---

Define `only` lazily in `makeTester` so importing `@effect/vitest` does not trigger `it.only` getters under `CI=true bun test`.

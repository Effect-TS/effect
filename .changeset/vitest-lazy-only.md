---
"@effect/vitest": patch
---

Fix importing `@effect/vitest` throwing under `bun test`, including in CI where Bun forbids `.only`.

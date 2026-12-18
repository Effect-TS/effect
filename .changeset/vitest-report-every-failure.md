---
"@effect/vitest": patch
---

Report every failure of an Effect test to Vitest, including finalizer failures after a timeout, instead of logging them alongside a single squashed error. Failures that Vitest would drop, such as those of parallel `beforeAll` cleanups, are still logged.

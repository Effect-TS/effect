---
"effect": patch
---

Fix concurrent `Effect.all` and `Effect.forEach` so a sibling failure during startup skips pending work and waits for interrupted workers to finish.

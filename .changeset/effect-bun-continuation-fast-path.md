---
"effect": patch
---

`Effect.map`, `Effect.match`, and `Effect.matchCause` no longer allocate a per-callback wrapper closure on Bun while preserving stack-trace filtering.

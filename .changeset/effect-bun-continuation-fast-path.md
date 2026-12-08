---
"effect": patch
---

Use computed method names for `Effect.map`, `Effect.match`, and `Effect.matchCause` continuations so JavaScriptCore (Bun) avoids the per-callback `internalCall` closure while preserving stack-trace filtering.

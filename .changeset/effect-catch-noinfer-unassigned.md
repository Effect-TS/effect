---
"effect": patch
---

Prevent data-first `Effect.catchTag`, `Effect.catchTags`, `Effect.catchReason`, `Effect.catchIf`, and `Effect.catchFilter` from inferring the optional `orElse` success type parameter from the contextual return type, which previously dropped unhandled errors when no `orElse` handler was passed.

---
"effect": patch
---

`Context.merge` no longer copies every service when the other context adds nothing or only a few new services, which makes `Effect.provideContext` with large contexts much cheaper.

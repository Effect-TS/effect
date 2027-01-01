---
"effect": patch
---

Fix `HttpApi` middleware attached more than once running at its first position instead of its last, which could fail requests with a missing service.

---
"effect": patch
---

TypeScript now rejects providers with events in `Component.provide`, which has no event handlers. Place these providers in a view with `onEmit`.

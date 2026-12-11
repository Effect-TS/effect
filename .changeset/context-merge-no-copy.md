---
"effect": patch
---

Avoid redundant full-map copies in `Context.merge` for self-merges, shared-base merges, contained merges into flat contexts, and merges with large overlaid right-hand contexts.

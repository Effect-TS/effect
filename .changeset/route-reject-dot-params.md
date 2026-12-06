---
"effect": patch
---

`Route` printing now throws for a `:name` param of `""`, `"."` or `".."`, instead of emitting a URL that parses to another route.

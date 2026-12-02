---
"@effect/vitest": patch
---

Fix unnamed `it.layer` blocks ignoring their `timeout`, and nested blocks rebuilding or releasing early the layer of an enclosing block.

---
"effect": patch
---

Speed up `Context.merge` on large contexts. A context merged with itself, as on every pull of `Stream.toPull`, or a flat context merged with services it already holds, as when a fiber re-provides its context, is no longer copied. A large overlaid right-hand context is no longer flattened to be merged.

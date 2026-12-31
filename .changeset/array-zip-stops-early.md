---
"effect": patch
---

Fix `Array.zip` and `Array.zipWith` reading both sources in full, so zipping with an infinite iterable now returns.

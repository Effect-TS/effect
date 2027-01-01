---
"@effect/ui-native": patch
---

Measure the nearest enclosing layoutable text node in `touchRectOf` so presses on nested text elements fire instead of failing against a zero rect.

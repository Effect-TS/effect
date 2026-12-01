---
"effect": patch
---

Hydration no longer cancels the submit of an SVG or MathML element named `form`; only HTML forms get the renderer's submit handling, as on a fresh mount.

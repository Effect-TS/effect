---
"effect": patch
---

Hydration no longer cancels the submit of an SVG element named `form`; only HTML forms get the renderer's submit handling, as on a fresh mount.

---
"@effect/ui-opentui": patch
---

Ignore `setAttr` and `setProp` updates on destroyed renderables in `OpenTuiHost` so quitting with a mounted input does not throw `EditBuffer is destroyed`.

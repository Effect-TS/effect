---
"effect": patch
"@effect/ui-devtools": patch
---

Add `onPropsChange` to `Component.define`, which sends a message when a mounted component gets new props, so its `update` can answer them before the next render.

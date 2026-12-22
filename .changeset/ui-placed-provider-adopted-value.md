---
"effect": patch
---

Fix readers placed in an `effect/ui` provider seeing its pre-`onPropsChange` shared value on their first render after the provider adopts a saved Model under changed props.

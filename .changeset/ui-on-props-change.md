---
"effect": patch
"@effect/ui-devtools": patch
---

Add `onPropsChange` to a component's `make` to turn prop changes into messages, so component authors can update the model before the next render without rebuilding the component.

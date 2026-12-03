---
"effect": patch
---

Fix `effect/ui` SSR attribute casing so SVG-named elements outside `<svg>` (and inside SVG HTML integration points) fold attribute names as HTML while SVG descendants preserve their casing.

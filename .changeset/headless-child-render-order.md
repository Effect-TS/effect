---
"effect": patch
---

Fix headless components rendering after the children they draw, which made a `Combobox` passed through `p.child` lose typed characters.

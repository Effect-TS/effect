---
"effect": patch
---

Add `focusHoldsOpen` to `Tooltip`. It is true by default, as before: keyboard focus on the trigger keeps the tooltip open after the pointer leaves. Set to false, the tooltip closes when the pointer leaves whatever opened it, as Radix's tooltip does, which helps when porting a Radix UI.

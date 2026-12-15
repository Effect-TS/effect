---
"effect": patch
---

Remove `data-starting-style` from the `effect/ui` kit's `Dialog`, `AlertDialog`, `Drawer` and `Popover` one frame after they open, instead of after focus moves in, so enter transitions start promptly.

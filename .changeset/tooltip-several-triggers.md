---
"effect": patch
---

One `Tooltip` can now serve several triggers. Give each trigger an `id`: `RequestedOpen` reports it as `triggerId`, and passing it back as the `triggerId` prop places the popup against that trigger. While the tooltip is open, hovering or focusing another trigger moves it there at once, and `data-moved` marks the move so a transition on `left` and `top` can slide only then.

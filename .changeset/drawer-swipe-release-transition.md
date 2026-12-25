---
"effect": patch
---

Fix `Drawer` jumping or closing without its exit transition when a Command such as `HtmlCommand.measure` or `HtmlCommand.focus` reads layout as a swipe is released.

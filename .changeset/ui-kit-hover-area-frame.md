---
"effect": patch
---

Fix hoverable `Tooltip`, `PreviewCard`, and `NavigationMenu` popups staying open when the pointer leaves them into an iframe: the iframe's document receives the moves that would close them, so a `pointerout` into a frame outside the hover area now counts as leaving it.

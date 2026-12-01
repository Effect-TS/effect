---
"effect": patch
---

Make `VirtualList` in `effect/ui/kit` use the `viewport` part's scroll limit as the end boundary for `End()`, `atEnd`, and `followEnd`, revealing trailing padding and content after the list. Keep `scrollContainer` and page scrolling relative to the list's end without pulling the scroller back when scrolled past it.

---
"effect": patch
---

Fix `VirtualList` emitting `ResizeObserver loop completed with undelivered notifications.` on mount by registering initial observation targets before observing the list and deferring new observations discovered during resize delivery.

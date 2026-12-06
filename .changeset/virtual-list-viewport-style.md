---
"effect": patch
---

Fix a `VirtualList` with `followEnd` snapping back to the end after a small scroll up, such as when a `ScrollArea` shares its viewport. It now follows only once the end moves further away.

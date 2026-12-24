---
"effect": patch
---

Fix closing a `Pool` leaking an item that was expiring, or returning before an invalidated item was released.

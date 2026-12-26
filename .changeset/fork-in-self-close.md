---
"effect": patch
---

Fix fibers hanging or being interrupted when they close their own scope through a parallel parent, such as the scope of merged layers, through the `ScopedCache` that owns it, or while starting with `startImmediately`.

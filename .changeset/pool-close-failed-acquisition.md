---
"effect": patch
---

Fix closing a `Pool` leaking the resources of an acquisition that failed while the pool was closing.

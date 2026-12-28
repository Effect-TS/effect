---
"effect": patch
---

Fix concurrent requests on a persisted `Chat` losing messages in the backing store when their saves finished out of order.

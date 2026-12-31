---
"effect": patch
---

Fix `MultipartParser` blocking the event loop when a request uses a very long boundary.

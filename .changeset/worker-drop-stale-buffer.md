---
"effect": patch
---

Discard buffered outgoing worker messages in `Worker.makePlatform` when a worker run exits so stale requests from a failed run are not sent to replacement workers.

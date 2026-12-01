---
"effect": patch
---

`effect/ui/MessageLog`'s `FetchStarted` entry now records `empty` (whether the entry held no `Success`) and `watcher` (the watching component path), and preserves each watch's render `causedBy` across batched flushes.

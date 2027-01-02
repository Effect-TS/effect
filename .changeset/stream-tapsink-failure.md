---
"effect": patch
---

Fix `Stream.tapSink` hiding a sink failure when the stream stops early, for example with `Stream.runHead`.

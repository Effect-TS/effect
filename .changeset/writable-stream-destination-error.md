---
"effect": patch
---

Fix `Sink.fromWritableStream` and `Channel.fromWritableStream` hanging when the destination errors while waiting for upstream input.

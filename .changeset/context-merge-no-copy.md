---
"effect": patch
---

`Context.merge` no longer copies every service when the other context is the same or only adds to it, making `Stream.toPull` and scope finalizers cheaper with large contexts.

---
"effect": patch
---

`Context.merge` no longer copies every service when the other context adds nothing or only a few new services, which makes re-providing a large context much cheaper, as `Stream.toPull` does on every pull.

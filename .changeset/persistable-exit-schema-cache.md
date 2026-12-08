---
"effect": patch
---

Cache `Persistable.exitSchema` and its JSON exit encoder/decoder by the shared schema descriptor instead of the request instance so fresh `Persistable.Class` requests reuse them.

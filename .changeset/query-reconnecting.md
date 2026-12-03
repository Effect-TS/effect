---
"effect": patch
---

Add `Query.reconnecting`, which a stream query's stream function calls when its connection drops to keep the last value shown with `waiting` until the next element.

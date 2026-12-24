---
"effect": patch
---

Fix effect atoms that call `get.setSelf` and complete synchronously losing their result. An effect that relied on its last `setSelf` value must now return that value.

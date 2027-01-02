---
"effect": patch
---

Fix `Multipart.makeChannel` dying, or repeating the previous field, when a part ends before its headers; it now fails with a `Parse` error.

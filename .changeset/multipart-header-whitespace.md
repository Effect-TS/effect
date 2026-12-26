---
"effect": patch
---

Fix `MultipartParser` keeping leading whitespace in a part's header value when the header is split across chunks.
